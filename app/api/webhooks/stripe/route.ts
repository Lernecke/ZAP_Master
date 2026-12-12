import { headers } from 'next/headers'
import { NextResponse } from 'next/server'
import Stripe from 'stripe'
import {
  getStripeServerClient,
  fulfillSystemPaymentFromStripeInvoice,
  refundSystemPaymentFromStripe,
} from '@/lib/stripe'
import { createAdminSupabaseClient } from '@/lib/supabase/server'

export async function POST(req: Request) {
  const bodyText = await req.text()
  const headerList = await headers()
  const signature = headerList.get('stripe-signature')

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET

  if (!webhookSecret) {
    console.error('STRIPE_WEBHOOK_SECRET is not configured in environment variables')
    return NextResponse.json(
      { error: 'Webhook secret is not configured' },
      { status: 500 }
    )
  }

  if (!signature) {
    return NextResponse.json(
      { error: 'Missing stripe-signature header' },
      { status: 400 }
    )
  }

  let event: Stripe.Event
  try {
    const stripe = getStripeServerClient()
    event = stripe.webhooks.constructEvent(bodyText, signature, webhookSecret)
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown webhook signature validation error'
    console.error(`Stripe Webhook Signature Verification Failed: ${errorMessage}`)
    return NextResponse.json({ error: `Webhook Error: ${errorMessage}` }, { status: 400 })
  }

  const adminSupabase = createAdminSupabaseClient()

  // NF05: Event-ID deduplication — atomically claim event.id only for handled, actionable events.
  // Duplicate deliveries hit Postgres unique violation (23505) and are acknowledged idempotently.
  let eventClaimed = false
  const claimWebhookEvent = async (): Promise<NextResponse | null> => {
    if (!event.id) return null
    const { error: claimError } = await adminSupabase
      .from('stripe_webhook_events')
      .insert({
        event_id: event.id,
        event_type: event.type,
      })

    if (claimError) {
      const pgCode = (claimError as { code?: string }).code
      if (pgCode === '23505') {
        return NextResponse.json({ received: true, duplicate: true })
      }
      console.warn('Could not record stripe_webhook_events claim, continuing with RPC idempotency:', claimError)
    } else {
      eventClaimed = true
    }
    return null
  }

  const releaseEventClaim = async () => {
    if (!eventClaimed || !event.id) return
    try {
      await adminSupabase
        .from('stripe_webhook_events')
        .delete()
        .eq('event_id', event.id)
    } catch (releaseErr) {
      console.error('Failed to release stripe_webhook_events claim for %s:', event.id, releaseErr)
    }
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const duplicateRes = await claimWebhookEvent()
        if (duplicateRes) return duplicateRes

        const session = event.data.object as Stripe.Checkout.Session
        const sessionId = session.id
        const paymentIntentId = typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id || null
        const stripeInvoiceId = typeof session.invoice === 'string'
          ? session.invoice
          : session.invoice?.id || null
        const isPaid = session.payment_status === 'paid'
        const status = isPaid ? 'succeeded' : 'processing'

        const { error } = await adminSupabase.rpc('process_stripe_payment_update', {
          p_checkout_session_id: sessionId,
          p_payment_intent_id: paymentIntentId,
          p_status: status,
          p_metadata: {
            customer_email: session.customer_details?.email || null,
            payment_status: session.payment_status,
            beneficiary_user_id: session.metadata?.beneficiary_user_id || null,
            ...(stripeInvoiceId ? { stripe_invoice_id: stripeInvoiceId } : {}),
            ...(session.metadata || {}),
          },
        })

        if (error) {
          console.error('Failed to update payment status for checkout.session.completed:', error)
          await releaseEventClaim()
          return NextResponse.json({ error: 'Database update failed' }, { status: 500 })
        }
        break
      }

      case 'invoice.paid':
      case 'invoice.payment_succeeded': {
        const duplicateRes = await claimWebhookEvent()
        if (duplicateRes) return duplicateRes

        const invoice = event.data.object as Stripe.Invoice
        await fulfillSystemPaymentFromStripeInvoice({
          adminSupabase,
          invoice,
        })
        break
      }

      case 'payment_intent.succeeded': {
        const duplicateRes = await claimWebhookEvent()
        if (duplicateRes) return duplicateRes

        const paymentIntent = event.data.object as Stripe.PaymentIntent
        const paymentIntentId = paymentIntent.id

        const { error } = await adminSupabase.rpc('process_stripe_payment_update', {
          p_checkout_session_id: null,
          p_payment_intent_id: paymentIntentId,
          p_status: 'succeeded',
          p_metadata: {
            payment_method_types: paymentIntent.payment_method_types,
          },
        })

        if (error) {
          console.error('Failed to update payment status for payment_intent.succeeded:', error)
        }
        break
      }

      case 'payment_intent.payment_failed': {
        const duplicateRes = await claimWebhookEvent()
        if (duplicateRes) return duplicateRes

        const paymentIntent = event.data.object as Stripe.PaymentIntent
        const paymentIntentId = paymentIntent.id

        const { error } = await adminSupabase.rpc('process_stripe_payment_update', {
          p_checkout_session_id: null,
          p_payment_intent_id: paymentIntentId,
          p_status: 'failed',
          p_metadata: {
            last_payment_error: paymentIntent.last_payment_error?.message || null,
          },
        })

        if (error) {
          console.error('Failed to update payment status for payment_intent.payment_failed:', error)
        }
        break
      }

      case 'charge.refunded': {
        const duplicateRes = await claimWebhookEvent()
        if (duplicateRes) return duplicateRes

        const charge = event.data.object as Stripe.Charge
        const paymentIntentId = typeof charge.payment_intent === 'string'
          ? charge.payment_intent
          : charge.payment_intent?.id || null
        const rawInvoice = (charge as unknown as { invoice?: string | { id: string } | null }).invoice
        const invoiceId = typeof rawInvoice === 'string'
          ? rawInvoice
          : rawInvoice?.id || null

        const result = await refundSystemPaymentFromStripe({
          adminSupabase,
          paymentIntentId,
          invoiceId,
          amountRefunded: charge.amount_refunded,
          metadata: charge.metadata || undefined,
        })

        if (result.error) {
          console.error('Failed to update payment status for charge.refunded:', result.error)
          await releaseEventClaim()
          return NextResponse.json({ error: 'Database update failed' }, { status: 500 })
        }
        break
      }

      case 'refund.created':
      case 'refund.updated':
      case 'charge.refund.updated': {
        const refund = event.data.object as Stripe.Refund
        if (refund.status && refund.status !== 'succeeded') {
          break
        }

        const duplicateRes = await claimWebhookEvent()
        if (duplicateRes) return duplicateRes

        let paymentIntentId = typeof refund.payment_intent === 'string'
          ? refund.payment_intent
          : refund.payment_intent?.id || null
        let invoiceId: string | null = null

        if (!paymentIntentId && refund.charge) {
          const chargeId = typeof refund.charge === 'string' ? refund.charge : refund.charge.id
          if (chargeId) {
            const stripe = getStripeServerClient()
            const charge = await stripe.charges.retrieve(chargeId)
            paymentIntentId = typeof charge.payment_intent === 'string'
              ? charge.payment_intent
              : charge.payment_intent?.id || null
            const rawInvoice = (charge as unknown as { invoice?: string | { id: string } | null }).invoice
            invoiceId = typeof rawInvoice === 'string'
              ? rawInvoice
              : rawInvoice?.id || null
          }
        }

        const result = await refundSystemPaymentFromStripe({
          adminSupabase,
          paymentIntentId,
          invoiceId,
          amountRefunded: refund.amount,
          metadata: refund.metadata || undefined,
        })

        if (result.error) {
          console.error('Failed to update payment status for %s:', event.type, result.error)
          await releaseEventClaim()
          return NextResponse.json({ error: 'Database update failed' }, { status: 500 })
        }
        break
      }

      case 'credit_note.created':
      case 'credit_note.updated': {
        const creditNote = event.data.object as Stripe.CreditNote
        if (creditNote.status !== 'issued') {
          break
        }

        const invoiceId = typeof creditNote.invoice === 'string'
          ? creditNote.invoice
          : creditNote.invoice?.id || null

        if (invoiceId) {
          const duplicateRes = await claimWebhookEvent()
          if (duplicateRes) return duplicateRes

          const result = await refundSystemPaymentFromStripe({
            adminSupabase,
            paymentIntentId: null,
            invoiceId,
            amountRefunded: creditNote.amount,
            metadata: {
              credit_note_id: creditNote.id,
              ...(creditNote.out_of_band_amount != null
                ? { out_of_band_amount: creditNote.out_of_band_amount }
                : {}),
              ...(creditNote.metadata || {}),
            },
          })

          if (result.error) {
            console.error('Failed to update payment status for %s:', event.type, result.error)
            await releaseEventClaim()
            return NextResponse.json({ error: 'Database update failed' }, { status: 500 })
          }
        }
        break
      }

      case 'invoice.voided':
      case 'invoice.marked_uncollectible': {
        const duplicateRes = await claimWebhookEvent()
        if (duplicateRes) return duplicateRes

        const invoice = event.data.object as Stripe.Invoice
        const result = await refundSystemPaymentFromStripe({
          adminSupabase,
          paymentIntentId: null,
          invoiceId: invoice.id,
          metadata: {
            invoice_event: event.type,
            ...(invoice.metadata || {}),
          },
        })

        if (result.error) {
          console.error('Failed to update payment status for %s:', event.type, result.error)
          await releaseEventClaim()
          return NextResponse.json({ error: 'Database update failed' }, { status: 500 })
        }
        break
      }

      default:
        // Unhandled event types are acknowledged safely
        break
    }

    return NextResponse.json({ received: true })
  } catch (error) {
    console.error('Stripe Webhook processing error for event %s:', event.type, error)
    await releaseEventClaim()
    return NextResponse.json(
      { error: 'Internal server error while processing webhook' },
      { status: 500 }
    )
  }
}

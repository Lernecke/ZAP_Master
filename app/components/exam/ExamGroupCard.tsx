import React from 'react'
import Link from 'next/link'
import { ChevronRight, Clock } from 'lucide-react'
import { Exam } from '@/types/exam'

interface Props {
  exam: Exam
  icon: React.ReactNode
  colorClass: string
}

export default function ExamGroupCard({ exam, icon, colorClass }: Props) {
  return (
    <div className="bg-card rounded-2xl border border-border p-6 shadow-sm hover:shadow-md transition-all duration-200 h-full flex flex-col relative group">
      <div className="flex justify-between items-start mb-4">
        <div className={`p-3 rounded-xl ${colorClass}`}>{icon}</div>
        <span className="text-sm font-bold text-muted-foreground bg-muted px-2 py-1 rounded-md border border-border">
          {exam.year}
        </span>
      </div>
      <h3 className="text-lg font-bold text-foreground mb-1">
        {exam.subject === 'German' ? 'Deutsch' : 'Mathematik'} {exam.year}
      </h3>
      <p className="text-sm text-muted-foreground mb-6">
        {exam.subject === 'German' ? '(Sprachprüfung)' : '(Langgymnasium)'}
      </p>
      <div className="mt-auto space-y-3">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{exam.questions.length} Aufgaben</span>
          {exam.meta?.time && (
            <span className="inline-flex items-center gap-1">
              <Clock size={14} />
              {exam.meta.time}
            </span>
          )}
        </div>
        <Link
          href={`/trainer/${exam.id}`}
          className="mt-4 flex items-center justify-center w-full gap-2 bg-primary text-primary-foreground hover:bg-primary/90 font-bold py-3 px-4 rounded-xl transition-all"
        >
          Lernen
          <ChevronRight size={16} />
        </Link>
      </div>
    </div>
  )
}

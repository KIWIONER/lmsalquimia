'use client';

import React, { useState } from 'react';
import { CheckCircle2, HelpCircle, RotateCcw, XCircle } from 'lucide-react';
import type { CardQuizQuestion } from '@/lib/domain/lessonProgress';

export interface CardMiniQuizProps {
  cardId: string;
  questions: CardQuizQuestion[];
  isCompleted: boolean;
  requireQuizToAdvance: boolean;
  onAllAnswered: (cardId: string) => void;
}

export const CardMiniQuiz: React.FC<CardMiniQuizProps> = ({
  cardId,
  questions,
  isCompleted,
  requireQuizToAdvance,
  onAllAnswered,
}) => {
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({});

  if (questions.length === 0) return null;

  const answeredCount = questions.filter(
    (q) => typeof selectedAnswers[q.id] === 'number'
  ).length;
  const allAnswered = answeredCount >= questions.length;

  const handleSelect = (questionId: string, optionIndex: number) => {
    setSelectedAnswers((prev) => {
      const next = { ...prev, [questionId]: optionIndex };
      const nextAnsweredCount = questions.filter(
        (q) => typeof next[q.id] === 'number'
      ).length;
      if (nextAnsweredCount >= questions.length) {
        onAllAnswered(cardId);
      }
      return next;
    });
  };

  const handleRetryQuestion = (questionId: string) => {
    setSelectedAnswers((prev) => {
      const next = { ...prev };
      delete next[questionId];
      return next;
    });
  };

  return (
    <section
      aria-label="Minicuestionario de la tarjeta"
      className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 shadow-2xs space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center shrink-0">
            <HelpCircle size={16} aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-800">
              Minicuestionario rápido
            </h3>
            <p className="text-[11px] text-slate-500">
              {requireQuizToAdvance
                ? 'Responde todas las preguntas para desbloquear el avance (puedes reintentar sin penalización).'
                : 'Autoevaluación opcional para repasar esta tarjeta.'}
            </p>
          </div>
        </div>

        <span
          className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
            isCompleted || allAnswered
              ? 'bg-medical-green-50 text-medical-green-700 border-medical-green-200'
              : 'bg-slate-50 text-slate-600 border-slate-200'
          }`}
        >
          {isCompleted || allAnswered
            ? 'Completado'
            : `${answeredCount}/${questions.length} respondidas`}
        </span>
      </div>

      <div className="space-y-3">
        {questions.map((q, qIndex) => {
          const selected = selectedAnswers[q.id];
          const isAnswered = typeof selected === 'number';
          const isCorrect = isAnswered && selected === q.correctIndex;

          return (
            <div
              key={q.id}
              className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 sm:p-4 space-y-2.5"
            >
              <p className="text-xs sm:text-sm font-semibold text-slate-800 leading-snug">
                {qIndex + 1}. {q.question}
              </p>

              <div className="grid gap-2">
                {q.options.map((opt, optIndex) => {
                  const isSelected = selected === optIndex;
                  const optCorrect = isAnswered && isSelected && isCorrect;
                  const optWrong = isAnswered && isSelected && !isCorrect;

                  return (
                    <button
                      key={`${q.id}-opt-${optIndex}`}
                      type="button"
                      onClick={() => handleSelect(q.id, optIndex)}
                      className={`text-left px-3 py-2 rounded-xl border text-xs font-medium transition-all flex items-center justify-between gap-2 ${
                        optCorrect
                          ? 'bg-medical-green-50 border-medical-green-400 text-medical-green-900'
                          : optWrong
                            ? 'bg-rose-50 border-rose-300 text-rose-900'
                            : isSelected
                              ? 'bg-slate-900 border-slate-900 text-white'
                              : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <span>{opt}</span>
                      {optCorrect && <CheckCircle2 size={15} className="text-medical-green-600 shrink-0" />}
                      {optWrong && <XCircle size={15} className="text-rose-600 shrink-0" />}
                    </button>
                  );
                })}
              </div>

              {isAnswered && (
                <div
                  role="status"
                  className={`rounded-xl px-3 py-2 text-xs flex flex-wrap items-start justify-between gap-2 border ${
                    isCorrect
                      ? 'bg-medical-green-50/80 border-medical-green-200 text-medical-green-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <p className="flex-1 min-w-0">
                    <strong>{isCorrect ? 'Correcto:' : 'Explicación:'}</strong> {q.explanation}
                  </p>
                  {!isCorrect && (
                    <button
                      type="button"
                      onClick={() => handleRetryQuestion(q.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-bold text-[11px] hover:bg-amber-100 transition-colors shrink-0"
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      Reintentar
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};

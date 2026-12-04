import type { Difficulty } from "./quiz.bank.ts";

export type { Difficulty };

export type QuizQuestion = {
  question: string;
  options: [string, string, string, string];
  correctIndex: number;
  correctAnswer?: string;
  explanation: string;
  difficulty: Difficulty;
};

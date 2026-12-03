import { query } from '../config/db';

export interface AiTemplateRow {
  id: number;
  pertanyaan: string;
  jawaban_saran: string;
  target_tempat_id: number | null;
}

async function list(): Promise<AiTemplateRow[]> {
  return query<AiTemplateRow[]>('SELECT id, pertanyaan, jawaban_saran, target_tempat_id FROM ai_prompt_templates ORDER BY id ASC');
}

export { list };

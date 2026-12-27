import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 기본 동작 상수 정의 (매직 넘버 방지)
export const DEFAULT_AI_PROVIDER = 'gemini'; // 'gemini' 또는 'nvidia'
export const DEFAULT_GEMINI_MODELS = [
  'gemini-2.0-flash',
  'gemini-1.5-flash',
  'gemini-2.0-flash-lite',
  'gemini-1.5-pro',
];
export const DEFAULT_GEMINI_MODEL = 'gemini-2.0-flash';

// NVIDIA Build 비전/멀티모달 추천 모델 풀 (실제 API 호출 검증 완료)
export const DEFAULT_NVIDIA_MODELS = [
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'meta/llama-3.2-90b-vision-instruct',
];
export const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';

export const DEFAULT_TTS_VOICE = 'en-US-JennyNeural';
export const DEFAULT_USE_LOCAL_OCR = false;
export const DEFAULT_POLL_INTERVAL_MS = 2000; // 화면 상태 주기적 폴링 간격 (2초)
export const DEFAULT_TURN_COOLDOWN_MS = 8000; // 발화 후 Speak 앱 인식 및 상대방 응답 대기 시간 (8초)
export const DEFAULT_AUDIO_FILENAME = 'temp_reply.mp3';

// 답변 문장 수 기본값 및 허용 범위 상수
export const DEFAULT_REPLY_MIN_SENTENCES = 5;
export const DEFAULT_REPLY_MAX_SENTENCES = 6;
export const MIN_ALLOWED_SENTENCES = 1;
export const MAX_ALLOWED_SENTENCES = 10;

// 재시도 및 지수 백오프 관련 상수
export const DEFAULT_GEMINI_TIMEOUT_MS = 8000; // Gemini API 1회 호출 최대 타임아웃 (8초)
export const DEFAULT_NVIDIA_TIMEOUT_MS = 12000; // NVIDIA API 1회 호출 최대 타임아웃 (12초)
export const INITIAL_BACKOFF_MS = 2000;
export const MAX_BACKOFF_MS = 30000;
export const BACKOFF_MULTIPLIER = 1.5;
export const MAX_RETRY_COUNT = 5;

// 설정된 Gemini 모델 리스트 파싱 함수
function parseGeminiModelList() {
  if (process.env.GEMINI_MODELS && process.env.GEMINI_MODELS.trim().length > 0) {
    return process.env.GEMINI_MODELS.split(',').map((m) => m.trim()).filter(Boolean);
  }
  if (process.env.GEMINI_MODEL && process.env.GEMINI_MODEL.trim().length > 0) {
    return [process.env.GEMINI_MODEL.trim()];
  }
  return DEFAULT_GEMINI_MODELS;
}

// 설정된 NVIDIA 모델 리스트 파싱 함수
function parseNvidiaModelList() {
  if (process.env.NVIDIA_MODELS && process.env.NVIDIA_MODELS.trim().length > 0) {
    return process.env.NVIDIA_MODELS.split(',').map((m) => m.trim()).filter(Boolean);
  }
  if (process.env.NVIDIA_MODEL && process.env.NVIDIA_MODEL.trim().length > 0) {
    return [process.env.NVIDIA_MODEL.trim()];
  }
  return DEFAULT_NVIDIA_MODELS;
}

// 설정 객체 구성
export const config = {
  aiProvider: (process.env.AI_PROVIDER || DEFAULT_AI_PROVIDER).toLowerCase().trim(),
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModels: parseGeminiModelList(),
  geminiModel: parseGeminiModelList()[0] || DEFAULT_GEMINI_MODEL,
  geminiTimeoutMs: Number(process.env.GEMINI_TIMEOUT_MS) || DEFAULT_GEMINI_TIMEOUT_MS,
  nvidiaApiKey: process.env.NVIDIA_API_KEY || '',
  nvidiaModels: parseNvidiaModelList(),
  nvidiaModel: parseNvidiaModelList()[0] || DEFAULT_NVIDIA_MODEL,
  nvidiaTimeoutMs: Number(process.env.NVIDIA_TIMEOUT_MS) || DEFAULT_NVIDIA_TIMEOUT_MS,
  useLocalOcr:
    process.env.USE_LOCAL_OCR !== undefined
      ? process.env.USE_LOCAL_OCR.trim().toLowerCase() === 'true'
      : DEFAULT_USE_LOCAL_OCR,
  ttsVoice: process.env.TTS_VOICE || DEFAULT_TTS_VOICE,
  replyMinSentences:
    process.env.REPLY_MIN_SENTENCES !== undefined && process.env.REPLY_MIN_SENTENCES.trim() !== ''
      ? Number(process.env.REPLY_MIN_SENTENCES)
      : DEFAULT_REPLY_MIN_SENTENCES,
  replyMaxSentences:
    process.env.REPLY_MAX_SENTENCES !== undefined && process.env.REPLY_MAX_SENTENCES.trim() !== ''
      ? Number(process.env.REPLY_MAX_SENTENCES)
      : DEFAULT_REPLY_MAX_SENTENCES,
  pollIntervalMs: Number(process.env.POLL_INTERVAL_MS) || DEFAULT_POLL_INTERVAL_MS,
  turnCooldownMs: Number(process.env.TURN_COOLDOWN_MS) || DEFAULT_TURN_COOLDOWN_MS,
  tempAudioPath: path.resolve(__dirname, '..', DEFAULT_AUDIO_FILENAME),
  adbPath: process.env.ADB_PATH || 'adb',
};

/**
 * 필수 환경 변수 및 설정값 유효성을 검증하는 함수
 * @throws {Error} 유효성 검증 실패 시 오류 발생
 */
export function validateConfig() {
  if (config.aiProvider === 'nvidia') {
    if (!config.nvidiaApiKey || config.nvidiaApiKey.trim() === '') {
      throw new Error(
        'AI_PROVIDER=nvidia 로 설정되었으나 NVIDIA_API_KEY가 없습니다. .env 파일에 NVIDIA_API_KEY를 입력해 주세요.'
      );
    }
  } else {
    if (!config.geminiApiKey || config.geminiApiKey.trim() === '') {
      throw new Error(
        'AI_PROVIDER=gemini 로 설정되었으나 GEMINI_API_KEY가 없습니다. .env 파일에 GEMINI_API_KEY를 입력해 주세요.'
      );
    }
  }

  if (
    !Number.isInteger(config.replyMinSentences) ||
    !Number.isInteger(config.replyMaxSentences) ||
    config.replyMinSentences < MIN_ALLOWED_SENTENCES ||
    config.replyMaxSentences > MAX_ALLOWED_SENTENCES ||
    config.replyMinSentences > config.replyMaxSentences
  ) {
    throw new Error(
      `답변 문장 수 설정이 올바르지 않습니다. REPLY_MIN_SENTENCES와 REPLY_MAX_SENTENCES는 ${MIN_ALLOWED_SENTENCES}~${MAX_ALLOWED_SENTENCES} 사이의 정수이며 최소값이 최대값 이하여야 합니다.`
    );
  }

  if (config.pollIntervalMs < 500) {
    throw new Error('POLL_INTERVAL_MS는 최소 500ms 이상이어야 합니다.');
  }

  if (config.turnCooldownMs < 1000) {
    throw new Error('TURN_COOLDOWN_MS는 최소 1000ms 이상이어야 합니다.');
  }
}

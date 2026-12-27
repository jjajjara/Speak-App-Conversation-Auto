import { config } from './config.js';
import {
  analyzeScreenAndGenerateReply as analyzeScreenWithGemini,
  analyzeScreenTextWithGemini,
  getCurrentModel as getCurrentGeminiModel,
} from './geminiService.js';
import {
  analyzeScreenWithNvidia,
  analyzeScreenTextWithNvidia,
  getCurrentNvidiaModel,
} from './nvidiaService.js';
import { extractScreenContextWithOcr } from './ocrService.js';

/**
 * 현재 활성화된 AI 공급자 이름을 반환하는 함수
 * @returns {string} 'gemini' 또는 'nvidia'
 */
export function getActiveProvider() {
  return config.aiProvider === 'nvidia' ? 'NVIDIA Build' : 'Google AI Studio (Gemini)';
}

/**
 * 현재 활성화된 AI 모델명을 반환하는 함수
 * @returns {string} 모델명
 */
export function getActiveModel() {
  return config.aiProvider === 'nvidia' ? getCurrentNvidiaModel() : getCurrentGeminiModel();
}

/**
 * 설정된 AI 공급자의 전체 모델 풀 리스트를 반환하는 함수
 * @returns {string[]} 모델 목록
 */
export function getActiveModelPool() {
  return config.aiProvider === 'nvidia' ? config.nvidiaModels : config.geminiModels;
}

/**
 * 설정된 AI 공급자(NVIDIA 또는 Gemini) 및 분석 모드(로컬 OCR 또는 비전)를 통해 화면을 분석하고 답변을 생성하는 통합 함수
 * @param {string} base64Image Base64 인코딩된 스크린샷 이미지 데이터
 * @returns {Promise<{ ready_to_speak: boolean, input_mode: string, partner_question: string, reply_text: string, current_status: string }>}
 */
export async function analyzeScreen(base64Image) {
  if (config.useLocalOcr) {
    const ocrContext = await extractScreenContextWithOcr(base64Image);
    // 학습 완료('레슨 완료' / '계속하기' 버튼) 감지 시 AI 호출 없이 즉시 완료 상태 반환
    if (ocrContext.isCompleted) {
      return {
        ready_to_speak: false,
        input_mode: 'WAITING',
        partner_question: '',
        reply_text: '',
        current_status: 'COMPLETED',
      };
    }

    if (config.aiProvider === 'nvidia') {
      return await analyzeScreenTextWithNvidia(ocrContext);
    }
    return await analyzeScreenTextWithGemini(ocrContext);
  }

  if (config.aiProvider === 'nvidia') {
    return await analyzeScreenWithNvidia(base64Image);
  }
  return await analyzeScreenWithGemini(base64Image);
}

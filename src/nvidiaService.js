import {
  config,
  INITIAL_BACKOFF_MS,
  MAX_BACKOFF_MS,
  BACKOFF_MULTIPLIER,
  MAX_RETRY_COUNT,
} from './config.js';

// NVIDIA Build 엔드포인트 URL 및 응답 토큰 상수
const NVIDIA_INVOKE_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const NVIDIA_MAX_TOKENS = 1024;

/**
 * 화면 분석을 위한 시스템 프롬프트를 생성하는 함수
 * @returns {string}
 */
function buildSystemPrompt() {
  const { replyMinSentences, replyMaxSentences } = config;
  return `[중요: 생각 과정(Reasoning)이나 부가 설명, 마크다운 텍스트 없이 오직 아래 명시된 JSON 객체 포맷만 그대로 출력하세요.]

당신은 영어 회화 앱 'Speak'의 모바일 화면을 실시간으로 분석하여 대화 봇을 보조하는 전문가입니다.
주어진 모바일 스크린샷 이미지를 분석하고, 오직 순수 JSON({ ... })만 반환하세요:

규칙:
1. input_mode 및 ready_to_speak 판별:
   - "ALREADY_RECORDING": 화면에 "지금 말하세요...", 오디오 파형, 하단 중앙에 위쪽 파란색 화살표(↑) 전송 버튼이 이미 표시되어 있는 상태입니다. (ready_to_speak: true)
   - "NEED_MIC_TAP": 화면 하단 중앙에 파란색 원형 마이크 아이콘이 보이고, "녹음 버튼을 누르세요" 또는 "탭하여 녹음 시작하기" 안내가 표시된 발화 대기 상태입니다. (ready_to_speak: true)
   - "WAITING": 상대방 AI 튜터가 아직 말하는 중이거나, 로딩 중이거나, 피드백/결과 화면이어서 사용자가 말할 차례가 아닌 상태입니다. (ready_to_speak: false)

2. partner_question:
   - 상대방(AI 튜터)의 가장 최근 말풍선(화면 왼쪽의 회색 말풍선)에 적힌 영어 텍스트를 **첫 문장부터 마지막 문장까지 빠짐없이 전체** 추출하세요.
   - 주의: 화면 오른쪽에 위치한 흰색 말풍선(사용자 본인의 발화)은 절대 포함하지 마세요.

3. reply_text:
   - ready_to_speak가 true인 경우, 상대방의 질문에 대답하는 총 ${replyMinSentences}~${replyMaxSentences}문장의 자연스럽고 친절한 구어체 영어를 생성하세요.
   - 각 문장은 반드시 짧고 간결한 단문 위주(한 문장당 약 5~10단어 내외)로 작성하세요. 길거나 복잡한 복문은 피하세요.
   - 짧은 문장들을 자연스럽게 이어서 생각, 이유, 간단한 예시, 혹은 상대방에게 건네는 가벼운 질문까지 담아 대답하세요.
   - 발화 차례가 아니면 빈 문자열("")을 반환하세요.

4. current_status:
   - "READY_TO_RECORD", "RECORDING", "AI_SPEAKING", "FEEDBACK", "COMPLETED", "OTHER" 중 하나.
   - 화면 하단에 '레슨 완료', '+ ... XP', 파란색 '계속하기' 버튼이 표시되어 학습이 끝난 상태라면 반드시 ready_to_speak: false, input_mode: "WAITING", current_status: "COMPLETED"를 반환하세요.

반환할 JSON 형식:
{
  "ready_to_speak": true,
  "input_mode": "ALREADY_RECORDING",
  "partner_question": "상대방의 최근 질문 영어",
  "reply_text": "답변 영어 문장",
  "current_status": "RECORDING"
}`;
}

let currentModelIndex = 0;

/**
 * 지정된 시간(ms)만큼 비동기로 대기하는 헬퍼 함수
 * @param {number} delayMs 대기할 밀리초
 * @returns {Promise<void>}
 */
function waitDelay(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/**
 * 지정된 시간(ms) 내에 완료되지 않으면 타임아웃 에러를 발생시키는 프로미스 래퍼 함수
 * @param {Promise<any>} promise 실행할 프로미스
 * @param {number} timeoutMs 타임아웃 시간 (밀리초)
 * @param {string} errorMessage 타임아웃 시 발생할 에러 메시지
 * @returns {Promise<any>}
 */
function withTimeout(promise, timeoutMs, errorMessage) {
  let timeoutId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(errorMessage));
    }, timeoutMs);
  });

  return Promise.race([
    promise.then((result) => {
      clearTimeout(timeoutId);
      return result;
    }),
    timeoutPromise,
  ]);
}

/**
 * 텍스트에서 마크다운 코드블록이나 불필요한 공백을 제거하고 순수 JSON 문자열을 안전하게 추출하는 함수
 * @param {string} rawText 모델이 반환한 원본 문자열
 * @returns {string} 순수 JSON 문자열
 */
function extractJsonString(rawText) {
  if (!rawText) return '';
  const trimmed = rawText.trim();

  // 1. 마크다운 코드블록 안의 json 추출 시도
  const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (codeBlockMatch) {
    return codeBlockMatch[1].trim();
  }

  // 2. 문자열 내의 첫 번째 '{' 와 마지막 '}' 사이 슬라이스 추출
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.substring(firstBrace, lastBrace + 1).trim();
  }

  return trimmed;
}

/**
 * 현재 활성화된 NVIDIA 모델명을 반환하는 함수
 * @returns {string}
 */
export function getCurrentNvidiaModel() {
  const models = config.nvidiaModels;
  return models[currentModelIndex % models.length];
}

/**
 * 다음 NVIDIA 모델로 전환하고 전환된 모델명을 반환하는 함수
 * @param {string} reason 전환 사유
 * @returns {string} 새로 전환된 모델 이름
 */
export function switchToNextNvidiaModel(reason = '') {
  const models = config.nvidiaModels;
  const oldModel = getCurrentNvidiaModel();
  currentModelIndex = (currentModelIndex + 1) % models.length;
  const newModel = getCurrentNvidiaModel();

  console.warn(
    `\n🔄 [NVIDIA 모델 자동 전환] "${oldModel}" 한도 도달 또는 오류 (${reason}) ➔ 다음 모델 "${newModel}" 로 즉시 전환합니다.\n`
  );
  return newModel;
}

/**
 * 에러 객체가 재시도 가능한 에러인지 판별하는 함수
 * @param {Error} error 에러 객체
 * @param {number} status HTTP 상태 코드
 * @returns {boolean}
 */
function isRetryableNvidiaError(error, status = 0) {
  const message = error ? error.message || '' : '';
  return (
    status === 404 ||
    status === 410 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    message.includes('404') ||
    message.includes('410') ||
    message.includes('429') ||
    message.includes('503') ||
    message.includes('504') ||
    message.includes('end of life') ||
    message.includes('Gone') ||
    message.includes('Not Found') ||
    message.includes('Rate limit') ||
    message.includes('quota') ||
    message.includes('시간 초과') ||
    message.includes('timeout')
  );
}

/**
 * 로컬 OCR 추출 결과를 바탕으로 NVIDIA 텍스트 모델에 전달할 프롬프트를 생성하는 함수
 * @param {{ lines: string[], buttonHint: string }} ocrContext OCR 추출 결과
 * @returns {string}
 */
function buildOcrTextPrompt(ocrContext) {
  const { replyMinSentences, replyMaxSentences } = config;
  const partnerText = ocrContext.latestPartnerQuestion
    ? ocrContext.latestPartnerQuestion
    : '(추출된 상대방 질문 없음)';
  const statusText =
    Array.isArray(ocrContext.statusTexts) && ocrContext.statusTexts.length > 0
      ? ocrContext.statusTexts.join(' / ')
      : '(없음)';

  return `${buildSystemPrompt()}

---
[로컬 Windows OCR 및 하단 버튼 색상 감지 결과]
- 하단 버튼 상태 힌트: ${ocrContext.buttonHint}
  (ALREADY_RECORDING이면 이미 녹음 중/전송 화살표 상태, NEED_MIC_TAP이면 마이크 버튼 탭 대기 상태, UNKNOWN이면 아래 상태 안내 문구로 판단)
- 화면 하단/상단 UI 상태 안내 문구: ${statusText}
- 상대방(AI 튜터)의 가장 최근 왼쪽 말풍선 전체 원문 (내 발화는 이미 제외됨, 일부 OCR 오타가 있을 수 있으니 문맥으로 자연스럽게 보정하되 처음부터 끝까지 모든 문장을 빠짐없이 유지하세요):
"${partnerText}"

위 상대방 말풍선 원문의 모든 내용을 바탕으로 partner_question(오타만 자연스럽게 보정한 전체 문장)과 ${replyMinSentences}~${replyMaxSentences}문장(짧은 단문 위주)의 영어 답변을 JSON으로 반환하세요.`;
}

/**
 * NVIDIA Build API를 호출하고 오류/한도 초과 시 모델 풀 자동 전환 및 재시도를 수행하는 공통 함수
 * @param {Array<object>} messages OpenAI 호환 messages 배열
 * @returns {Promise<{ ready_to_speak: boolean, input_mode: string, partner_question: string, reply_text: string, current_status: string }>}
 */
async function invokeNvidiaWithFailover(messages) {
  let currentDelay = INITIAL_BACKOFF_MS;
  const totalModelsCount = config.nvidiaModels.length;

  for (let attempt = 1; attempt <= MAX_RETRY_COUNT; attempt++) {
    const activeModel = getCurrentNvidiaModel();

    try {
      const requestPayload = {
        model: activeModel,
        messages,
        chat_template_kwargs: { enable_thinking: false },
        response_format: { type: 'json_object' },
        temperature: 0.1,
        max_tokens: NVIDIA_MAX_TOKENS,
        stream: false,
      };

      const fetchPromise = fetch(NVIDIA_INVOKE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.nvidiaApiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(requestPayload),
      });

      // API 호출 타임아웃 적용 (기본 12초)
      const response = await withTimeout(
        fetchPromise,
        config.nvidiaTimeoutMs,
        `NVIDIA API 응답 시간 초과 (${config.nvidiaTimeoutMs / 1000}초)`
      );

      if (!response.ok) {
        const errorText = await response.text();
        const error = new Error(`HTTP ${response.status}: ${errorText}`);
        error.status = response.status;
        throw error;
      }

      const responseJson = await response.json();
      const rawContent = responseJson?.choices?.[0]?.message?.content;

      if (!rawContent || rawContent.trim().length === 0) {
        throw new Error('NVIDIA API로부터 빈 응답이 수신되었습니다.');
      }

      const jsonString = extractJsonString(rawContent);
      let parsedData;
      try {
        parsedData = JSON.parse(jsonString);
      } catch (parseError) {
        // 모델이 JSON 규격을 지키지 않고 일반 텍스트를 출력한 경우 즉시 다음 모델로 전환
        if (totalModelsCount > 1) {
          switchToNextNvidiaModel('JSON 형식 미준수 및 파싱 오류');
          continue;
        }
        throw new Error(`JSON 파싱 실패: ${parseError.message} (원본 텍스트: ${jsonString.substring(0, 100)}...)`);
      }

      return {
        ready_to_speak: Boolean(parsedData.ready_to_speak),
        input_mode: String(parsedData.input_mode || 'WAITING').toUpperCase(),
        partner_question: String(parsedData.partner_question || '').trim(),
        reply_text: String(parsedData.reply_text || '').trim(),
        current_status: String(parsedData.current_status || 'UNKNOWN').toUpperCase(),
      };
    } catch (error) {
      const message = error.message || '';
      const status = error.status || 0;
      const isRetryable = isRetryableNvidiaError(error, status);

      // 모델 풀에 다른 모델이 있고 일시적 오류, 지원 종료(410/404), 또는 한도 초과인 경우 즉시 전환
      if (totalModelsCount > 1 && isRetryable) {
        const switchReason =
          status === 410 || message.includes('end of life') || message.includes('Gone')
            ? '모델 지원 종료 EOL (410 Gone)'
            : status === 404 || message.includes('Not Found')
            ? '모델 미지원 또는 찾을 수 없음 (404 Not Found)'
            : status === 429
            ? '할당량/요청 한도 도달 (429)'
            : status === 503
            ? '서버 일시 부하 (503)'
            : message.includes('시간 초과')
            ? `응답 지연 시간 초과 (${config.nvidiaTimeoutMs / 1000}초)`
            : '일시적 통신 오류';

        switchToNextNvidiaModel(switchReason);
        continue;
      }

      if (isRetryable && attempt < MAX_RETRY_COUNT) {
        console.warn(
          `[경고] NVIDIA 모델 [${activeModel}] 일시적 오류: ${message.substring(0, 100)}...\n${currentDelay / 1000}초 후 재시도합니다... (시도 ${attempt}/${MAX_RETRY_COUNT})`
        );
        await waitDelay(currentDelay);
        currentDelay = Math.min(currentDelay * BACKOFF_MULTIPLIER, MAX_BACKOFF_MS);
      } else {
        throw new Error(`NVIDIA 화면 분석 실패 (모델 ${activeModel}, 시도 ${attempt}): ${error.message}`);
      }
    }
  }

  throw new Error(`NVIDIA API 호출 최대 재시도 횟수(${MAX_RETRY_COUNT})를 초과했습니다.`);
}

/**
 * 스크린샷 Base64 이미지를 NVIDIA Build Vision API로 분석하여 답변과 상태를 도출하는 함수
 * @param {string} base64Image Base64 인코딩된 스크린샷 문자열
 * @returns {Promise<{ ready_to_speak: boolean, input_mode: string, partner_question: string, reply_text: string, current_status: string }>}
 */
export async function analyzeScreenWithNvidia(base64Image) {
  if (!base64Image || typeof base64Image !== 'string' || base64Image.trim().length === 0) {
    throw new Error('유효하지 않은 Base64 이미지 데이터입니다.');
  }

  return invokeNvidiaWithFailover([
    {
      role: 'user',
      content: [
        { type: 'text', text: buildSystemPrompt() },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${base64Image}` } },
      ],
    },
  ]);
}

/**
 * 로컬 OCR 추출 텍스트를 NVIDIA 텍스트 API로 분석하여 답변과 상태를 도출하는 함수 (이미지 안전 검사 503 우회용)
 * @param {{ lines: string[], buttonHint: string }} ocrContext OCR 추출 결과
 * @returns {Promise<{ ready_to_speak: boolean, input_mode: string, partner_question: string, reply_text: string, current_status: string }>}
 */
export async function analyzeScreenTextWithNvidia(ocrContext) {
  if (!ocrContext || !Array.isArray(ocrContext.lines)) {
    throw new Error('유효하지 않은 OCR 컨텍스트 데이터입니다.');
  }

  return invokeNvidiaWithFailover([
    {
      role: 'user',
      content: buildOcrTextPrompt(ocrContext),
    },
  ]);
}

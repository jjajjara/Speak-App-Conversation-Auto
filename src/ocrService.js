import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const OCR_SCRIPT_PATH = path.join(__dirname, 'ocrScreen.ps1');
const TEMP_OCR_IMAGE_PATH = path.resolve(__dirname, '..', 'temp_ocr_screen.png');
const OCR_TIMEOUT_MS = 10000;

// 화면 레이아웃 비율 상수 (해상도 독립적 판별용)
const HEADER_CUTOFF_Y_RATIO = 0.10; // 상단 상태바 및 타이틀 영역 제외
const FOOTER_CUTOFF_Y_RATIO = 0.78; // 하단 파형/버튼 영역 제외
const PARTNER_MAX_START_X_RATIO = 0.22; // 왼쪽 정렬 상대 말풍선 최대 시작 X 비율 (내 말풍선은 0.30+ 시작)
const BUBBLE_LINE_GAP_RATIO = 0.05; // 같은 말풍선 내 줄 간격 최대 비율
const MIN_TEXT_WIDTH_RATIO = 0.08; // 스피커 아이콘 등 좁은 노이즈 제외 최소 너비 비율

// UI 상태/안내 문구 필터 키워드 (대화 말풍선에서 제외)
const UI_STATUS_KEYWORDS = [
  '지금 말하세요',
  '탭하여 녹음',
  '녹음 버튼을 누르세요',
  '죄송해요',
  '다시 한번 녹음',
  '무슨 말을 해야할지',
  '힌트를 눌러보세요',
  '대화 설정을 할 수 있습니다',
  '자유 토픽 롤플레이',
  '레슨 완료',
  '계속하기',
];

// 학습 완료 화면 감지 키워드 및 최소 Y 비율 상수
const LESSON_COMPLETE_KEYWORDS = ['레슨 완료', '계속하기'];
const LESSON_COMPLETE_MIN_Y_RATIO = 0.70;

/**
 * RGB 색상 값이 진한 파란색 버튼(마이크 버튼/화살표) 계열인지 판별하는 함수
 * @param {{ r: number, g: number, b: number }} color RGB 색상 객체
 * @returns {boolean}
 */
function isDeepBlueColor(color) {
  return color.b >= 200 && color.r <= 80 && color.g <= 130;
}

/**
 * RGB 색상 값이 연한 하늘색 링(녹음 중 외곽 링) 계열인지 판별하는 함수
 * @param {{ r: number, g: number, b: number }} color RGB 색상 객체
 * @returns {boolean}
 */
function isLightBlueRingColor(color) {
  return color.b >= 220 && color.r >= 180 && color.g >= 180;
}

/**
 * OCR 라인이 UI 상태 안내 문구이거나 아이콘 노이즈인지 판별하는 함수
 * @param {{ text: string, x: number, y: number, maxX: number }} line OCR 라인 객체
 * @param {number} width 화면 너비
 * @returns {boolean}
 */
function isUiNoiseOrStatusLine(line, width) {
  const text = line.text || '';
  if (UI_STATUS_KEYWORDS.some((keyword) => text.includes(keyword))) {
    return true;
  }

  const lineWidth = (line.maxX || 0) - (line.x || 0);
  // 좁은 영역에 잡힌 아이콘 오인식('바)', '0', 'X' 등) 제외
  if (lineWidth < width * MIN_TEXT_WIDTH_RATIO && text.length <= 4 && !/[a-zA-Z]{2,}/.test(text)) {
    return true;
  }

  return false;
}

/**
 * 추출된 OCR 라인 목록에서 왼쪽 정렬(상대방 AI 튜터)의 가장 최근 말풍선 전체 문장을 추출하는 함수
 * 오른쪽 정렬된 사용자 본인 말풍선(x > width * 0.22)은 제외합니다.
 * @param {Array<{ text: string, x: number, y: number, maxX: number }>} rawLines OCR 라인 목록
 * @param {number} width 화면 너비
 * @param {number} height 화면 높이
 * @returns {string} 가장 최근 상대방 말풍선 전체 텍스트
 */
function extractLatestPartnerBubble(rawLines, width, height) {
  if (!width || !height || rawLines.length === 0) {
    return '';
  }

  const minY = height * HEADER_CUTOFF_Y_RATIO;
  const maxY = height * FOOTER_CUTOFF_Y_RATIO;
  const maxPartnerStartX = width * PARTNER_MAX_START_X_RATIO;
  const maxLineGap = height * BUBBLE_LINE_GAP_RATIO;

  // 1. 대화 영역 내 왼쪽 정렬(상대방 말풍선) 라인만 필터링
  const partnerLines = rawLines
    .filter((line) => {
      if (line.y < minY || line.y > maxY) return false;
      if (line.x > maxPartnerStartX) return false; // 내 말풍선(오른쪽 정렬) 제외
      if (isUiNoiseOrStatusLine(line, width)) return false;
      return true;
    })
    .sort((a, b) => a.y - b.y);

  if (partnerLines.length === 0) {
    return '';
  }

  // 2. 세로 간격(Y gap) 기준으로 말풍선 블록 단위로 그룹화
  const blocks = [];
  let currentBlock = [partnerLines[0]];

  for (let i = 1; i < partnerLines.length; i++) {
    const prev = partnerLines[i - 1];
    const curr = partnerLines[i];
    if (curr.y - prev.y <= maxLineGap) {
      currentBlock.push(curr);
    } else {
      blocks.push(currentBlock);
      currentBlock = [curr];
    }
  }
  blocks.push(currentBlock);

  // 3. 가장 아래쪽(가장 최근) 상대방 말풍선 블록의 모든 줄을 하나로 결합
  const latestBlock = blocks[blocks.length - 1];
  return latestBlock.map((line) => line.text).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * 추출된 OCR 라인 목록에서 학습 완료('레슨 완료', '계속하기' 버튼) 화면인지 판별하는 함수
 * @param {Array<{ text: string, y: number }>} rawLines OCR 라인 목록
 * @param {number} height 화면 높이
 * @returns {boolean} 학습 완료 여부
 */
function detectLessonCompleted(rawLines, height) {
  const minY = height ? height * LESSON_COMPLETE_MIN_Y_RATIO : 0;
  return rawLines.some(
    (line) =>
      line.y >= minY &&
      LESSON_COMPLETE_KEYWORDS.some((keyword) => (line.text || '').includes(keyword))
  );
}

/**
 * 추출된 OCR 텍스트와 하단 버튼 색상을 바탕으로 발화 상태 힌트를 추론하는 함수
 * @param {Array<{ text: string }>} rawLines OCR 라인 목록
 * @param {{ r: number, g: number, b: number }} centerColor 하단 중앙 버튼 중심 RGB
 * @param {{ r: number, g: number, b: number }} ringColor 하단 중앙 버튼 외곽 링 RGB
 * @returns {string} 'ALREADY_RECORDING' | 'NEED_MIC_TAP' | 'UNKNOWN'
 */
function inferButtonStateHint(rawLines, centerColor, ringColor) {
  const joinedText = rawLines.map((l) => l.text).join(' ');

  if (joinedText.includes('지금 말하세요')) {
    return 'ALREADY_RECORDING';
  }
  if (joinedText.includes('탭하여 녹음') || joinedText.includes('녹음 버튼을 누르세요')) {
    return 'NEED_MIC_TAP';
  }

  if (isLightBlueRingColor(ringColor) && isDeepBlueColor(centerColor)) {
    return 'ALREADY_RECORDING';
  }
  if (isDeepBlueColor(ringColor)) {
    return 'NEED_MIC_TAP';
  }

  return 'UNKNOWN';
}

/**
 * Base64 PNG 스크린샷을 Windows 내장 OCR 및 픽셀 색상 분석으로 파싱하는 함수
 * @param {string} base64Image Base64 인코딩된 스크린샷 문자열
 * @returns {Promise<{ lines: string[], latestPartnerQuestion: string, statusTexts: string[], buttonHint: string, width: number, height: number, centerColor: object, ringColor: object }>}
 */
export async function extractScreenContextWithOcr(base64Image) {
  if (!base64Image || typeof base64Image !== 'string' || base64Image.trim().length === 0) {
    throw new Error('OCR 분석을 위한 Base64 이미지 데이터가 유효하지 않습니다.');
  }

  const imageBuffer = Buffer.from(base64Image, 'base64');
  fs.writeFileSync(TEMP_OCR_IMAGE_PATH, imageBuffer);

  try {
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', OCR_SCRIPT_PATH, '-ImagePath', TEMP_OCR_IMAGE_PATH],
      { timeout: OCR_TIMEOUT_MS, encoding: 'utf8' }
    );

    const trimmed = (stdout || '').trim();
    if (!trimmed) {
      throw new Error('Windows OCR 스크립트가 빈 결과를 반환했습니다.');
    }

    const parsed = JSON.parse(trimmed);
    const width = parsed.width || 0;
    const height = parsed.height || 0;
    const rawLines = Array.isArray(parsed.lines)
      ? parsed.lines.map((item) =>
          typeof item === 'string' ? { text: item, x: 0, y: 0, maxX: 0 } : item
        )
      : [];

    const centerColor = parsed.centerColor || { r: 0, g: 0, b: 0 };
    const ringColor = parsed.ringColor || { r: 0, g: 0, b: 0 };
    const isCompleted = detectLessonCompleted(rawLines, height);
    const buttonHint = isCompleted ? 'COMPLETED' : inferButtonStateHint(rawLines, centerColor, ringColor);
    const latestPartnerQuestion = isCompleted ? '' : extractLatestPartnerBubble(rawLines, width, height);
    const statusTexts = rawLines
      .map((l) => l.text)
      .filter((text) => UI_STATUS_KEYWORDS.some((keyword) => text.includes(keyword)));

    return {
      lines: rawLines.map((l) => l.text),
      isCompleted,
      latestPartnerQuestion,
      statusTexts,
      buttonHint,
      width,
      height,
      centerColor,
      ringColor,
    };
  } finally {
    try {
      if (fs.existsSync(TEMP_OCR_IMAGE_PATH)) {
        fs.unlinkSync(TEMP_OCR_IMAGE_PATH);
      }
    } catch {
      // 임시 파일 정리 실패는 무시
    }
  }
}

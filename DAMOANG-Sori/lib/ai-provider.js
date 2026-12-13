import { streamChat } from './llm.js';

export function nanoOptions({ images = false } = {}) {
  return {
    expectedInputs: [{ type: 'text', languages: ['ko'] }, ...(images ? [{ type: 'image' }] : [])],
    expectedOutputs: [{ type: 'text', languages: ['ko'] }]
  };
}

function nanoAPI() {
  if (!globalThis.LanguageModel?.create) {
    throw new Error('이 Chrome에는 내장 AI Prompt API가 없습니다. 지원되는 Chrome과 기기를 사용해 주세요.');
  }
  return globalThis.LanguageModel;
}

export async function nanoAvailability({ images = false } = {}) {
  try {
    const status = await nanoAPI().availability(nanoOptions({ images }));
    const descriptions = {
      available: '한국어 사용 가능 · 모델 준비됨',
      downloadable: '모델 다운로드 필요 · 준비 버튼을 눌러 주세요.',
      downloading: '모델 다운로드 중',
      unavailable: '한국어 또는 선택한 입력 형식을 지원하지 않는 Chrome/기기입니다.'
    };
    return { status, message: descriptions[status] || `상태: ${status}` };
  } catch (err) {
    return { status: 'unavailable', message: `사용 불가: ${err.message}` };
  }
}

// Call directly from a user click: the first model download needs user activation.
export async function prepareNano({ images = false, signal, onProgress = () => {} } = {}) {
  const session = await nanoAPI().create({
    ...nanoOptions({ images }), signal,
    monitor(monitor) {
      monitor.addEventListener('downloadprogress', event => onProgress(event.loaded));
    }
  });
  session.destroy();
}

export function aiConfigured(settings) {
  return settings.llmProvider === 'nano' || Boolean(settings.llmEndpoint && settings.llmModel);
}

export async function streamAI(settings, messages, { signal, onDelta = () => {}, image } = {}) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (settings.llmProvider !== 'nano') {
    const payload = messages.map(message => ({ ...message }));
    if (image) {
      const last = payload.at(-1);
      last.content = [
        { type: 'text', text: last.content },
        { type: 'image_url', image_url: { url: image.dataUrl } }
      ];
    }
    return streamChat({
      endpoint: settings.llmEndpoint, apiKey: settings.llmApiKey, model: settings.llmModel,
      temperature: settings.llmTemperature, temperatureAuto: settings.llmTemperatureAuto
    }, payload, { signal, onDelta });
  }

  const api = nanoAPI();
  const modalities = nanoOptions({ images: Boolean(image) });
  // Automatic broadcasting cannot start a download after the user gesture expires.
  const availability = await api.availability(modalities);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (availability !== 'available') {
    throw new Error(availability === 'unavailable'
      ? 'Chrome 내장 AI가 한국어 또는 이미지 입력을 지원하지 않습니다.'
      : '설정에서 Chrome 내장 AI 모델 준비를 먼저 완료해 주세요.');
  }
  let session;
  try {
    const options = {
      ...modalities, signal,
      initialPrompts: messages.filter(m => m.role === 'system')
    };
    if (!settings.llmTemperatureAuto && api.params) {
      const params = await api.params();
      options.topK = params.defaultTopK;
      options.temperature = Math.min(settings.llmTemperature, params.maxTemperature);
    }
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    session = await api.create(options);
    const prompts = messages.filter(m => m.role !== 'system').map(m => ({ ...m }));
    if (image) {
      const last = prompts.at(-1);
      last.content = [{ type: 'text', value: last.content }, { type: 'image', value: image.blob }];
    }
    let result = '';
    for await (const chunk of session.promptStreaming(prompts, { signal })) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      result += chunk;
      onDelta(chunk);
    }
    if (!result.trim()) throw new Error('Chrome 내장 AI가 빈 대본을 반환했습니다.');
    return result;
  } finally {
    session?.destroy();
  }
}

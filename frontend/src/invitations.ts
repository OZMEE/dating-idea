export function normalizeInviteToken(value: string) {
  // Код использует латиницу и цифры. Unicode-символы не должны превращаться в другой код.
  return value.trim().replace(/[a-z]/g, (letter) => letter.toUpperCase());
}

export function normalizeInviteCode(value: string) {
  // Разрешаем пробелы между символами, сохраняя опечатки для проверки кода.
  return normalizeInviteToken(value.replace(/\s+/g, ''));
}

export function normalizeInviteInput(value: string) {
  const input = value.trim();
  // Ссылку и код разбираем по их формату, чтобы адрес сайта не стал частью кода приглашения.
  if (!input.includes('/') && !input.includes('?') && !input.includes('#')) {
    return normalizeInviteCode(input);
  }
  try {
    const url = new URL(input);
    return url.protocol === 'https:' || url.protocol === 'http:' ? readRoomInvite(url) : '';
  } catch {
    return '';
  }
}

export function validInviteCode(code: string) {
  // Стандартный API выдаёт восьмисимвольные коды. В старых игровых ссылках их шесть.
  return /^(?:[A-Z0-9]{6}|[A-Z0-9]{8})$/.test(code);
}

function hashParams(url: URL) {
  const hash = url.hash.slice(1).replace(/^\?/, '');
  return new URLSearchParams(hash.includes('=') ? hash : '');
}

export function readRoomInvite(url: URL) {
  // В VK новая ссылка может прийти во фрагменте. Невалидный фрагмент не отменяет рабочий код в query.
  for (const params of [hashParams(url), url.searchParams]) {
    const code = normalizeInviteToken(params.get('room') ?? '');
    if (validInviteCode(code)) return code;
  }
  return '';
}

export function roomHash(code: string) {
  return 'room=' + encodeURIComponent(code);
}

export function roomLocation(source: URL, code = '') {
  const url = new URL(source);
  const params = hashParams(url);
  if (params.has('room') || code) {
    if (code) params.set('room', code);
    else params.delete('room');
    url.hash = params.toString();
  }
  url.searchParams.delete('room');
  return url;
}

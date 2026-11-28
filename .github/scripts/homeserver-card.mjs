// 홈서버(gawon-dev) 공개 API 를 읽어 터미널 모양 상태 카드 SVG 를 그림
// 값은 포트폴리오 홈 화면에 이미 공개된 것만 씀. 응답이 없으면 offline 카드를 그림
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SITE = 'https://gawon-dev.tail7c7524.ts.net';
const OUT = process.argv[2] ?? 'dist/homeserver.svg';
const TIMEOUT_MS = 15_000;
const RETRIES = 3;
const DEPLOY_LIMIT = 3;

// 포트폴리오 숨은 터미널(guest-terminal)과 같은 색
const C = {
  bg: '#0e1116',
  bar: '#1b2028',
  border: '#2b3137',
  fg: '#d6dde6',
  dim: '#7f8a97',
  green: '#7ee2a0',
  blue: '#7fb4ff',
  red: '#ff8f8f',
  gold: '#f5c86b',
  track: '#262c36',
};
const FONT =
  "'IBM Plex Mono','SFMono-Regular',Menlo,Consolas,'Liberation Mono','Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',monospace";
const WIDTH = 840;
const ROW = 26;
const BAR_W = 200;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 노트북 Wi-Fi 가 잠깐 끊기는 정도로 offline 을 그리지 않게 몇 번 다시 시도함
const getJson = async (pathname) => {
  let lastError;
  for (let attempt = 1; attempt <= RETRIES; attempt += 1) {
    try {
      const res = await fetch(`${SITE}${pathname}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`${pathname} 응답 ${res.status}`);
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < RETRIES) await sleep(5_000);
    }
  }
  throw lastError;
};

const escapeXml = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// 13px 고정폭 글꼴 기준 대략 너비. 한글은 영문 두 칸 정도
const textWidth = (text) => [...text].reduce((sum, ch) => sum + (ch.codePointAt(0) > 0x2e80 ? 13 : 7.8), 0);

const truncate = (text, maxWidth) => {
  if (textWidth(text) <= maxWidth) return text;
  let out = '';
  for (const ch of text) {
    if (textWidth(`${out}${ch}…`) > maxWidth) break;
    out += ch;
  }
  return `${out}…`;
};

// 서울 시각을 YYYY-MM-DD HH:mm 조각으로 나눔
const seoulParts = (iso) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(iso));
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
};

const formatUptime = (seconds) => {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  return days > 0 ? `${days}일 ${hours}시간` : `${hours}시간 ${minutes}분`;
};

const text = (x, y, content, { fill = C.fg, size = 13, anchor = 'start', weight = 400 } = {}) =>
  `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${content}</text>`;

const span = (content, fill) => `<tspan fill="${fill}">${escapeXml(content)}</tspan>`;

const prompt = (y, command) =>
  text(32, y, `${span('gawon@gawon-dev', C.green)}${span(':', C.fg)}${span('~', C.blue)}${span(`$ ${command}`, C.fg)}`);

// 높을수록 나쁜 값(온도, 메모리)과 낮을수록 나쁜 값(배터리)의 색을 따로 정함
const levelColor = (percent, { lowIsBad = false } = {}) => {
  const p = lowIsBad ? 100 - percent : percent;
  if (p >= 80) return C.red;
  if (p >= 60) return C.gold;
  return C.green;
};

const bar = (x, y, percent, color) => {
  const clamped = Math.max(0, Math.min(100, percent));
  return [
    `<rect x="${x}" y="${y - 9}" width="${BAR_W}" height="8" rx="4" fill="${C.track}"/>`,
    `<rect x="${x}" y="${y - 9}" width="${Math.round((BAR_W * clamped) / 100)}" height="8" rx="4" fill="${color}"/>`,
  ].join('');
};

const metricRow = (y, label, value, { percent, color, note } = {}) =>
  [
    text(32, y, escapeXml(label), { fill: C.dim }),
    text(110, y, escapeXml(value), { fill: color ?? C.fg }),
    percent === undefined ? '' : bar(200, y, percent, color ?? C.green),
    note ? text(420, y, escapeXml(note), { fill: C.dim }) : '',
  ].join('\n  ');

const batteryNote = (battery) => {
  if (battery.charging) return '충전 중';
  if (battery.pluggedIn) return '전원 연결됨';
  return '배터리로 버티는 중';
};

const deployRow = (y, deploy) => {
  const ok = deploy.result === 'success';
  const at = seoulParts(deploy.deployedAt);
  return [
    text(32, y, ok ? '✓' : '✗', { fill: ok ? C.green : C.red }),
    text(52, y, escapeXml(deploy.commit), { fill: C.blue }),
    text(130, y, escapeXml(truncate(deploy.subject, 440))),
    text(660, y, `${deploy.durationSec}s`, { fill: C.dim, anchor: 'end' }),
    text(808, y, `${at.month}-${at.day} ${at.hour}:${at.minute}`, { fill: C.dim, anchor: 'end' }),
  ].join('\n  ');
};

let server;
let deploys = [];
try {
  server = await getJson('/api/server');
  ({ deploys } = await getJson('/api/deploys'));
} catch (err) {
  console.log(`::warning::홈서버 응답 없음 (${err.message}). offline 카드를 그림`);
}

const rows = [];
let y = 68;
rows.push(prompt(y, 'homeserver status'));
y += ROW + 4;

if (server) {
  rows.push(metricRow(y, '상태', '● online', { color: C.green }));
  y += ROW;
  rows.push(metricRow(y, '가동', formatUptime(server.uptime)));
  y += ROW;
  if (typeof server.cpuTemp === 'number') {
    rows.push(
      metricRow(y, 'CPU', `${server.cpuTemp}°C`, {
        percent: server.cpuTemp,
        color: levelColor(server.cpuTemp),
        note: `load ${server.load} · ${server.cores}코어`,
      }),
    );
    y += ROW;
  }
  rows.push(
    metricRow(y, '메모리', `${server.memoryUsedPercent}%`, {
      percent: server.memoryUsedPercent,
      color: levelColor(server.memoryUsedPercent),
    }),
  );
  y += ROW;
  if (server.battery) {
    rows.push(
      metricRow(y, '배터리', `${server.battery.percent}%`, {
        percent: server.battery.percent,
        color: levelColor(server.battery.percent, { lowIsBad: true }),
        note: batteryNote(server.battery),
      }),
    );
    y += ROW;
  }

  const recent = deploys.slice(0, DEPLOY_LIMIT);
  if (recent.length > 0) {
    y += 14;
    rows.push(prompt(y, `tail -n ${recent.length} deploys.log`));
    y += ROW + 4;
    for (const deploy of recent) {
      rows.push(deployRow(y, deploy));
      y += ROW;
    }
  }
} else {
  rows.push(metricRow(y, '상태', '● offline', { color: C.red }));
  y += ROW;
  rows.push(metricRow(y, '', '지금은 응답이 없습니다. 노트북이 쉬는 중일 수 있어요'));
  y += ROW;
}

// 마지막 줄은 깜빡이는 커서로 끝냄
y += 14;
const cursorX = 32 + textWidth('gawon@gawon-dev:~$ ') + 2;
rows.push(prompt(y, ''));
rows.push(
  `<rect x="${cursorX}" y="${y - 12}" width="8" height="15" fill="${C.fg}"><animate attributeName="opacity" values="1;1;0;0" keyTimes="0;0.5;0.5;1" dur="1.1s" repeatCount="indefinite"/></rect>`,
);

const height = y + 24;
const now = seoulParts(new Date().toISOString());
const updatedAt = `${now.year}-${now.month}-${now.day} ${now.hour}:${now.minute}`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="홈서버 gawon-dev 상태">
<title>홈서버 gawon-dev 상태 (${updatedAt} KST 기준)</title>
<defs><clipPath id="card"><rect width="${WIDTH}" height="${height}" rx="12"/></clipPath></defs>
<g clip-path="url(#card)" font-family="${FONT}">
  <rect width="${WIDTH}" height="${height}" fill="${C.bg}"/>
  <rect width="${WIDTH}" height="36" fill="${C.bar}"/>
  <circle cx="20" cy="18" r="6" fill="#ff5f57"/>
  <circle cx="40" cy="18" r="6" fill="#febc2e"/>
  <circle cx="60" cy="18" r="6" fill="#28c840"/>
  ${text(WIDTH / 2, 23, 'gawon@gawon-dev — 집 노트북 홈서버', { fill: C.dim, anchor: 'middle' })}
  ${text(WIDTH - 16, 23, `${updatedAt} KST`, { fill: C.dim, size: 11, anchor: 'end' })}
  ${rows.join('\n  ')}
</g>
<rect x="0.5" y="0.5" width="${WIDTH - 1}" height="${height - 1}" rx="12" fill="none" stroke="${C.border}"/>
</svg>
`;

await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, svg);
console.log(`${OUT} 를 그림 (${server ? 'online' : 'offline'})`);

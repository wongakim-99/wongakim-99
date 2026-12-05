// README 프로젝트 카드가 쓰는 GitHub 레포 미리보기 이미지를 assets/projects 에 받아 둠
// 미리보기 서버(opengraph.githubassets.com)는 요청 제한(429)이 잦아 README 에서 바로 부르면 카드가 깨짐
// 받을 레포는 README 의 assets/projects/<owner>__<repo>.png 경로에서 읽음. 같은 레포면 같은 바이트가 와서 안 바뀌면 커밋도 없음
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const README = 'README.md';
const DIR = 'assets/projects';
const TIMEOUT_MS = 15_000;
const RETRIES = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const download = async (repo) => {
  for (let attempt = 1; attempt <= RETRIES; attempt += 1) {
    try {
      const res = await fetch(`https://opengraph.githubassets.com/gawon/${repo}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.ok && res.headers.get('content-type')?.startsWith('image/png')) {
        return Buffer.from(await res.arrayBuffer());
      }
      console.log(`${repo} 응답 ${res.status} (${attempt}/${RETRIES})`);
    } catch (err) {
      console.log(`${repo} 요청 실패 ${err.message} (${attempt}/${RETRIES})`);
    }
    if (attempt < RETRIES) await sleep(10_000 * attempt);
  }
  return null;
};

const readme = await readFile(README, 'utf8');
const repos = [
  ...new Set([...readme.matchAll(/assets\/projects\/([\w.-]+)__([\w.-]+)\.png/g)].map(([, owner, name]) => `${owner}/${name}`)),
];

await mkdir(DIR, { recursive: true });
for (const repo of repos) {
  const image = await download(repo);
  if (image) {
    await writeFile(`${DIR}/${repo.replace('/', '__')}.png`, image);
    console.log(`${repo} 미리보기 받음`);
  } else {
    // 못 받으면 지난번 이미지를 그대로 둬서 카드가 깨지지 않게 함
    console.log(`::warning::${repo} 미리보기를 못 받아 기존 이미지를 그대로 둠`);
  }
  // 요청 제한에 덜 걸리게 레포 사이에 쉬어 감
  await sleep(3_000);
}

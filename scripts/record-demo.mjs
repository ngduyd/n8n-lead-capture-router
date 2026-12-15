#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMAGE = process.env.N8N_IMAGE || 'n8nio/n8n:3.5.6';
const CONTAINER = 'n8n-recorder';
const PORT = 5678;
const BASE = `http://localhost:${PORT}`;
const OWNER_EMAIL = 'demo@example.com';
const OWNER_PASSWORD = 'DemoPass1234';
const FFMPEG = existsSync('/usr/sbin/ffmpeg') ? '/usr/sbin/ffmpeg' : 'ffmpeg';
const GIF_FPS = 8;
const GIF_WIDTH = 1100;
const GIF_MAX_BYTES = 5 * 1024 * 1024;
const VIEWPORT = { width: 1280, height: 800 };
const WORKFLOW_FILE = 'lead-capture-router.demo.json';
const WEBHOOK_PATH = '/webhook/lead-capture';

const CAPTIONS = {
  intro: 'Lead Capture Router · demo workflow',
  '01-hot': '01 hot lead → accepted · route hot',
  '02-duplicate': '02 duplicate lead → duplicate',
  '03-invalid': '03 invalid payload → rejected · invalid_email',
};

const HOLD_SECONDS = {
  intro: 4,
  '01-hot': 5,
  '02-duplicate': 5,
  '03-invalid': 5,
};

const EVENT_FILES = [
  'hot.json',
  'duplicate.json',
  'invalid.json',
];

function docker(...args) {
  return spawnSync('docker', args, { encoding: 'utf8' });
}

function loadPlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_MODULE) {
    candidates.push(path.join(path.resolve(process.env.PLAYWRIGHT_MODULE), 'package.json'));
  }
  candidates.push(path.join(ROOT, 'package.json'));
  for (const base of candidates) {
    try {
      const req = createRequire(base);
      return req('playwright');
    } catch {}
  }
  return createRequire(import.meta.url)('playwright');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class Client {
  constructor() {
    this.cookie = '';
  }

  async request(method, pathname, body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(BASE + pathname, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { status: res.status, headers: res.headers, data };
  }

  async api(method, pathname, body) {
    const res = await this.request(method, pathname, body);
    if (res.status >= 400) {
      throw new Error(`${method} ${pathname} -> ${res.status} ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async waitReady() {
    for (let i = 0; i < 120; i += 1) {
      try {
        const res = await this.request('GET', '/rest/settings');
        if (res.status === 200 && res.data && res.data.data) return;
      } catch {}
      await sleep(2000);
    }
    throw new Error('n8n did not become ready');
  }

  async setupOwner() {
    await this.api('POST', '/rest/owner/setup', {
      email: OWNER_EMAIL,
      firstName: 'Demo',
      lastName: 'User',
      password: OWNER_PASSWORD,
    });
    const res = await this.request('POST', '/rest/login', {
      emailOrLdapLoginId: OWNER_EMAIL,
      password: OWNER_PASSWORD,
    });
    if (res.status >= 400) throw new Error(`login -> ${res.status}`);
    const rawCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie') || ''];
    const auth = rawCookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('n8n-auth='));
    if (!auth) throw new Error('login did not return n8n-auth cookie');
    this.cookie = auth;
    return auth.slice('n8n-auth='.length);
  }

  async createWorkflow(wf) {
    const body = {
      name: wf.name,
      nodes: wf.nodes || [],
      connections: wf.connections || {},
      settings: wf.settings || {},
    };
    const data = await this.api('POST', '/rest/workflows', body);
    const created = data.data || data;
    return { id: created.id, versionId: created.versionId, name: wf.name };
  }

  async activate(id, versionId) {
    await this.api('POST', `/rest/workflows/${id}/activate`, { versionId });
  }

  async importWorkflow(filePath) {
    const wf = JSON.parse(readFileSync(filePath, 'utf8'));
    return this.createWorkflow(wf);
  }

  async postWebhook(pathname, payload) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const res = await this.request('POST', pathname, payload);
      const raw = JSON.stringify(res.data);
      if (res.status === 404 && raw.includes('not registered') && attempt < 29) {
        await sleep(500);
        continue;
      }
      return res;
    }
    throw new Error('webhook retries exhausted');
  }

  async latestExecution(workflowId) {
    const queries = [
      `/rest/executions?filter=${encodeURIComponent(JSON.stringify({ workflowId }))}&limit=1`,
      `/rest/executions?limit=20&filter=${encodeURIComponent(JSON.stringify({ workflowId }))}`,
      '/rest/executions?limit=50',
    ];
    for (const query of queries) {
      let res;
      try {
        res = await this.request('GET', query);
      } catch {
        continue;
      }
      if (res.status >= 400) continue;
      const payload = res.data && res.data.data !== undefined ? res.data.data : res.data;
      const list = payload && Array.isArray(payload.results)
        ? payload.results
        : Array.isArray(payload) ? payload : [];
      const owned = list.filter((e) => String(e.workflowId) === String(workflowId));
      if (owned.length) {
        owned.sort((a, b) => Number(b.id) - Number(a.id));
        return { exec: owned[0], endpoint: query };
      }
    }
    throw new Error(`could not find execution for workflow ${workflowId}`);
  }
}

async function captureFrames(page, dir, frames) {
  const shot = async (name, caption) => {
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({ path: file });
    frames.push({ file, holdSeconds: HOLD_SECONDS[name] || 3 });
    console.log(`captured ${name} (${caption})`);
  };
  return shot;
}

async function injectCaption(page, text) {
  await page.evaluate((caption) => {
    let el = document.getElementById('demo-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demo-caption';
      Object.assign(el.style, {
        position: 'fixed',
        bottom: '18px',
        left: '50%',
        transform: 'translateX(-50%)',
        background: 'rgba(17, 24, 39, 0.94)',
        color: '#ffffff',
        fontSize: '22px',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
        padding: '10px 24px',
        borderRadius: '8px',
        boxShadow: '0 4px 18px rgba(0,0,0,0.35)',
        zIndex: '2147483647',
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
      });
      document.body.appendChild(el);
    }
    el.textContent = caption;
  }, text);
}

async function openCanvas(page, url, caption) {
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2000);
  await injectCaption(page, caption);
  await page.waitForTimeout(300);
}

async function dismissProductionChecklist(page) {
  const panelText = page.getByText('Production Checklist', { exact: false }).first();
  const confirmText = page.getByText('Ignore suggested actions globally', { exact: false }).first();
  const stillOpen = async () => (await panelText.isVisible().catch(() => false))
    || (await confirmText.isVisible().catch(() => false));
  if (!(await stillOpen())) return true;

  for (let attempt = 0; attempt < 6 && (await stillOpen()); attempt += 1) {
    if (await confirmText.isVisible().catch(() => false)) {
      const confirmButton = page
        .locator('button, [role="button"]')
        .filter({ hasText: /^Ignore for all workflows$/i })
        .last();
      if (await confirmButton.isVisible().catch(() => false)) {
        await confirmButton.click({ timeout: 5000 }).catch(() => {});
      } else {
        await page.keyboard.press('Escape').catch(() => {});
      }
    } else {
      const ignoreLink = page
        .locator('a, button, [role="button"]')
        .filter({ hasText: /Ignore for all workflows/i })
        .first();
      if (await ignoreLink.isVisible().catch(() => false)) {
        await ignoreLink.click({ timeout: 5000 }).catch(() => {});
      } else {
        const closeButton = page
          .locator('button[aria-label="Close"], button[aria-label*="close" i], [role="dialog"] button:has(svg), .el-popper button:has(svg), .el-popover button:has(svg)')
          .filter({ hasNotText: /Ignore|Set up|Learn more|Cancel/i })
          .first();
        if (await closeButton.isVisible().catch(() => false)) {
          await closeButton.click({ timeout: 3000 }).catch(() => {});
        } else {
          await page.keyboard.press('Escape').catch(() => {});
        }
      }
    }
    await page.waitForTimeout(600);
  }

  return !(await stillOpen());
}

function buildFrameSequence(workDir, frames) {
  let index = 0;
  for (const frame of frames) {
    const count = Math.max(1, Math.round(frame.holdSeconds * GIF_FPS));
    for (let i = 0; i < count; i += 1) {
      const target = path.join(workDir, `frame_${String(index).padStart(4, '0')}.png`);
      copyFileSync(frame.file, target);
      index += 1;
    }
  }
  return index;
}

function encodeGif(workDir, frameCount, outputPath) {
  const vf = [
    `fps=${GIF_FPS}`,
    `scale=${GIF_WIDTH}:-1:flags=lanczos`,
    'split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3',
  ].join(',');
  const run = spawnSync(FFMPEG, [
    '-y',
    '-framerate', String(GIF_FPS),
    '-i', path.join(workDir, 'frame_%04d.png'),
    '-frames:v', String(frameCount),
    '-vf', vf,
    '-loop', '0',
    outputPath,
  ], { encoding: 'utf8' });
  if (run.status !== 0) {
    throw new Error(`ffmpeg failed (${run.status}): ${run.stderr}`);
  }
}

async function main() {
  const { chromium } = loadPlaywright();
  const volume = `n8n_recorder_${process.pid}`;
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'n8n-demo-'));
  const framesDir = path.join(tempRoot, 'shots');
  const seqDir = path.join(tempRoot, 'seq');
  mkdirSync(framesDir, { recursive: true });
  mkdirSync(seqDir, { recursive: true });
  const outputPath = path.join(ROOT, 'docs', 'demo.gif');
  let browser;
  let client;

  try {
    docker('rm', '-f', CONTAINER);
    docker('volume', 'rm', volume);
    const started = docker(
      'run', '-d', '--rm',
      '--name', CONTAINER,
      '-p', `${PORT}:5678`,
      '-v', `${volume}:/home/node/.n8n`,
      '-e', 'N8N_DIAGNOSTICS_ENABLED=false',
      '-e', 'N8N_PERSONALIZATION_ENABLED=false',
      IMAGE,
    );
    if (started.status !== 0) {
      throw new Error(started.stderr || started.stdout || 'docker run failed');
    }

    client = new Client();
    await client.waitReady();
    const authCookie = await client.setupOwner();

    const workflow = await client.importWorkflow(path.join(ROOT, 'workflows', WORKFLOW_FILE));
    await client.activate(workflow.id, workflow.versionId);

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: VIEWPORT });
    await context.addCookies([{
      name: 'n8n-auth',
      value: authCookie,
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      secure: false,
    }]);
    const page = await context.newPage();
    const captured = [];
    const shot = await captureFrames(page, framesDir, captured);

    await openCanvas(page, `${BASE}/workflow/${workflow.id}`, CAPTIONS.intro);
    if (await dismissProductionChecklist(page)) {
      await page.waitForTimeout(600);
      await injectCaption(page, CAPTIONS.intro);
      await shot('intro', CAPTIONS.intro);
    } else {
      console.log('intro skipped: Production Checklist panel still visible');
    }

    let executionEndpoint = null;
    for (const filename of EVENT_FILES) {
      const stem = filename.replace(/\.json$/, '');
      const payload = JSON.parse(readFileSync(path.join(ROOT, 'sample-payloads', filename), 'utf8'));
      const res = await client.postWebhook(WEBHOOK_PATH, payload);
      const body = res.data || {};
      const decision = body.status ?? 'unknown';
      const detail = body.route ?? (body.errors && body.errors.length ? body.errors.join(',') : body.action);
      console.log(`event ${stem}: HTTP ${res.status} status=${decision}${detail ? ` detail=${detail}` : ''}`);
      const { exec, endpoint } = await client.latestExecution(workflow.id);
      if (!executionEndpoint) {
        executionEndpoint = endpoint;
        console.log(`execution endpoint: ${endpoint}`);
      }
      const execUrl = `${BASE}/workflow/${workflow.id}/executions/${exec.id}`;
      console.log(`  execution ${exec.id} -> ${execUrl}`);
      const name = Object.keys(CAPTIONS).find((key) => key.endsWith(`-${stem}`));
      await openCanvas(page, execUrl, CAPTIONS[name]);
      await shot(name, CAPTIONS[name]);
    }

    await browser.close();
    browser = undefined;

    const frameCount = buildFrameSequence(seqDir, captured);
    encodeGif(seqDir, frameCount, outputPath);
    const bytes = statSync(outputPath).size;
    const duration = (frameCount / GIF_FPS).toFixed(1);
    console.log(`demo.gif: ${frameCount} frames @ ${GIF_FPS} fps, ${duration}s, ${bytes} bytes (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
    if (bytes > GIF_MAX_BYTES) {
      throw new Error(`demo.gif exceeds ${GIF_MAX_BYTES} bytes`);
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    docker('rm', '-f', CONTAINER);
    docker('volume', 'rm', volume);
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});

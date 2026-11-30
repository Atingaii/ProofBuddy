import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Deterministic browser fixture suite for the ProofBuddy Project Work view.
// All /api/** and /ws/** traffic is intercepted locally; zero real Hub or model traffic occurs.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHROMIUM_PATH = '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';
const PAGE_SIZE = 50;

function resolveExecutablePath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  return existsSync(DEFAULT_CHROMIUM_PATH) ? DEFAULT_CHROMIUM_PATH : undefined;
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      server.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

async function waitUntil(predicate, message = 'condition did not converge', timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(lastError ? `${message} (last error: ${lastError.message})` : message);
}

async function startViteDevServer() {
  const port = await findFreePort();
  const viteBin = path.join(__dirname, 'node_modules', 'vite', 'bin', 'vite.js');
  const logs = [];
  const child = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: __dirname,
    env: { ...process.env, BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitUntil(async () => {
      if (child.exitCode !== null) {
        throw new Error(`Vite exited early (${child.exitCode}): ${logs.join('')}`);
      }
      try {
        const res = await fetch(url);
        return res.ok;
      } catch {
        return false;
      }
    }, `Vite dev server failed to start on ${url}`, 30000);
  } catch (err) {
    child.kill('SIGTERM');
    throw err;
  }
  return {
    url,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already exited.
          }
          resolve();
        }, 4000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

async function startStaticServer(staticDir) {
  const rootDir = path.resolve(staticDir);
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  const indexHtmlPath = path.join(rootDir, 'index.html');
  assert.ok(existsSync(indexHtmlPath), `TEST_STATIC_DIR missing index.html: ${indexHtmlPath}`);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
      let filePath = path.resolve(rootDir, relPath);
      if (filePath !== rootDir && !filePath.startsWith(rootPrefix)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let useFallback = false;
      try {
        const info = await stat(filePath);
        if (info.isDirectory()) {
          useFallback = true;
        }
      } catch {
        useFallback = true;
      }

      if (useFallback) {
        if (reqUrl.pathname.startsWith('/assets/') || reqUrl.pathname.startsWith('/api/')) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        filePath = indexHtmlPath;
      }

      const ext = path.extname(filePath).toLowerCase();
      const body = await readFile(filePath);
      res.writeHead(200, { 'Content-Type': STATIC_MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(body);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err instanceof Error ? err.message : String(err));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}`;
  return {
    url,
    async stop() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function assertAllowedKeys(payload, allowedKeys, contextLabel) {
  assert.ok(payload && typeof payload === 'object' && !Array.isArray(payload), `${contextLabel}: expected JSON object`);
  const allowed = new Set(allowedKeys);
  const actualKeys = Object.keys(payload);
  for (const key of actualKeys) {
    assert.ok(
      allowed.has(key),
      `${contextLabel}: unexpected unknown field "${key}" (Go DisallowUnknownFields would reject); got keys [${actualKeys.join(', ')}]`,
    );
  }
}

function paginateById(itemsNewestFirst, beforeId) {
  let start = 0;
  if (beforeId) {
    const idx = itemsNewestFirst.findIndex((item) => item.id === beforeId);
    if (idx === -1) return { items: [], nextBeforeId: '' };
    start = idx + 1;
  }
  const slice = itemsNewestFirst.slice(start, start + PAGE_SIZE);
  const hasMore = start + PAGE_SIZE < itemsNewestFirst.length;
  return {
    items: structuredClone(slice),
    nextBeforeId: hasMore && slice.length > 0 ? slice[slice.length - 1].id : '',
  };
}

function paginateRevisions(revisionsDesc, beforeVersion) {
  const filtered = beforeVersion > 0 ? revisionsDesc.filter((rev) => rev.version < beforeVersion) : revisionsDesc;
  const slice = filtered.slice(0, PAGE_SIZE);
  const hasMore = filtered.length > PAGE_SIZE;
  return {
    revisions: structuredClone(slice),
    nextBeforeVersion: hasMore && slice.length > 0 ? slice[slice.length - 1].version : 0,
  };
}

function createFixtureBackend() {
  const now = 1760000000;
  const agents = [
    {
      id: 'agent-online',
      name: 'Workstation Alpha',
      machineId: 'machine-alpha',
      hostname: 'alpha.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/proof-alpha', '/srv/repos/proof-beta'],
      capabilities: {
        approvalPolicy: 'never',
        sandbox: 'workspace-write',
        orchestrationLiveInput: 1,
        orchestration: { codex: { available: true }, claude: { available: true } },
      },
    },
    {
      id: 'agent-offline',
      name: 'Archive Server Offline',
      machineId: 'machine-offline',
      hostname: 'archive.local',
      online: false,
      lastSeenAt: now - 7200,
      workingDirs: ['/srv/repos/offline-archive'],
    },
    {
      id: 'agent-nodirs',
      name: 'Unconfigured Machine',
      machineId: 'machine-nodirs',
      hostname: 'nodirs.local',
      online: true,
      lastSeenAt: now,
      workingDirs: [],
    },
  ];

  // Store projects in newest-first order (matching SQLite ORDER BY rowid DESC).
  const projects = [];
  const requirementsByProject = new Map();
  const revisionsByRequirement = new Map();
  const tasksByProject = new Map();

  // Seed 56 projects: prj_paginated + 55 seeded projects (1 archived) -> 50 on page 1 + 6 on page 2.
  const paginatedProject = {
    id: 'prj_paginated',
    name: 'Paginated Formal Suite',
    description: 'Fixture project with >50 requirements, >50 tasks, and >50 requirement revisions.',
    agentId: 'agent-online',
    cwd: '/srv/repos/proof-alpha',
    createdAt: now - 10,
  };
  projects.push(paginatedProject);

  for (let i = 55; i >= 1; i -= 1) {
    const id = `prj_seed_${String(i).padStart(3, '0')}`;
    projects.push({
      id,
      name: `Seeded Project ${String(i).padStart(2, '0')}`,
      description: `Seeded fixture project #${i}`,
      agentId: i % 2 === 0 ? 'agent-online' : 'agent-offline',
      cwd: i % 2 === 0 ? '/srv/repos/proof-beta' : '/srv/repos/offline-archive',
      createdAt: now - 100 - (56 - i),
      ...(i === 3 ? { archivedAt: now - 50 } : {}),
    });
    requirementsByProject.set(id, []);
    tasksByProject.set(id, []);
  }

  // Populate prj_paginated with 55 requirements (newest first) + req_deep (55 revisions) + 55 tasks.
  const pagedReqs = [];
  const deepReq = {
    id: 'req_deep',
    projectId: paginatedProject.id,
    title: 'Deep History Spec',
    currentVersion: 55,
    createdAt: now - 200,
  };
  pagedReqs.push(deepReq);
  const deepRevs = [];
  for (let v = 55; v >= 1; v -= 1) {
    deepRevs.push({
      requirementId: deepReq.id,
      version: v,
      specification: `Deep specification body at version ${v}.`,
      reason: v === 1 ? '' : `Revision rationale for version ${v}`,
      affectedTaskIds: [],
      createdAt: now - 200 + v,
    });
  }
  revisionsByRequirement.set(deepReq.id, deepRevs);

  for (let i = 54; i >= 1; i -= 1) {
    const reqId = `req_seed_${String(i).padStart(3, '0')}`;
    pagedReqs.push({
      id: reqId,
      projectId: paginatedProject.id,
      title: `Seeded Requirement ${String(i).padStart(2, '0')}`,
      currentVersion: 1,
      createdAt: now - 300 - (55 - i),
    });
    revisionsByRequirement.set(reqId, [
      {
        requirementId: reqId,
        version: 1,
        specification: `Initial spec for seeded requirement ${i}.`,
        reason: '',
        affectedTaskIds: [],
        createdAt: now - 300 - (55 - i),
      },
    ]);
  }
  requirementsByProject.set(paginatedProject.id, pagedReqs);

  const pagedTasks = [];
  for (let i = 55; i >= 1; i -= 1) {
    const taskId = `ptk_seed_${String(i).padStart(3, '0')}`;
    const isLinked = i % 3 !== 0;
    pagedTasks.push({
      id: taskId,
      projectId: paginatedProject.id,
      ...(isLinked ? { requirementId: deepReq.id, requirementVersion: 55 } : {}),
      title: `Seeded Task ${String(i).padStart(2, '0')}`,
      goal: `Goal for seeded task ${i}`,
      status: 'ready',
      createdAt: now - 400 - (56 - i),
      updatedAt: now - 400 - (56 - i),
    });
  }
  tasksByProject.set(paginatedProject.id, pagedTasks);

  let seq = 1;
  const requests = [];
  const mutations = [];
  const state = {
    forceDirectoryUnavailable: false,
  };

  function findProject(projectId) {
    return projects.find((item) => item.id === projectId);
  }

  function injectRemoteRevision(projectId, reqId, { specification, reason, affectedTaskIds = [] }) {
    const project = findProject(projectId);
    assert.ok(project, `missing project ${projectId}`);
    const reqs = requirementsByProject.get(projectId) || [];
    const req = reqs.find((item) => item.id === reqId);
    assert.ok(req, `missing requirement ${reqId}`);
    const nextVersion = req.currentVersion + 1;
    const rev = {
      requirementId: reqId,
      version: nextVersion,
      specification,
      reason,
      affectedTaskIds: [...affectedTaskIds],
      createdAt: now + seq++,
    };
    req.currentVersion = nextVersion;
    const list = revisionsByRequirement.get(reqId) || [];
    list.unshift(rev);
    revisionsByRequirement.set(reqId, list);
    const tasks = tasksByProject.get(projectId) || [];
    for (const taskId of affectedTaskIds) {
      const task = tasks.find((item) => item.id === taskId && item.requirementId === reqId);
      if (task) {
        task.requirementVersion = nextVersion;
        task.status = 'needs_review';
        task.updatedAt = rev.createdAt;
      }
    }
    return rev;
  }

  async function handleRoute(route) {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();
    const rawBody = req.postData();
    requests.push({ method, pathname, search: url.search, rawBody });

    const errorJson = (status, code, message) => route.fulfill({ status, json: { error: message, code, message } });

    if (pathname === '/api/me' && method === 'GET') {
      return route.fulfill({
        json: {
          nativeUserInputProtocolVersion: 3,
          user: { id: 'usr_fixture', username: 'qa_owner', createdAt: now - 10000, features: [] },
        },
      });
    }
    if (pathname === '/api/agents' && method === 'GET') {
      return route.fulfill({ json: { agents: structuredClone(agents) } });
    }
    if (pathname === '/api/sessions' && method === 'GET') {
      return route.fulfill({ json: { sessions: [] } });
    }
    if (pathname === '/api/orchestrations' && method === 'GET') {
      return route.fulfill({ json: { runs: [] } });
    }
    const getOrchRunMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)$/);
    if (getOrchRunMatch && method === 'GET') {
      const runId = decodeURIComponent(getOrchRunMatch[1]);
      return route.fulfill({
        json: {
          run: {
            id: runId,
            agentId: 'agent-online',
            title: `Run ${runId}`,
            prompt: 'Fixture orchestration run',
            mode: 'collaboration',
            workerPair: 'claude-codex',
            executionMode: 'dynamic',
            maxTurns: 2,
            status: 'completed',
            createdAt: now - 180,
            updatedAt: now - 120,
          },
        },
      });
    }
    if (pathname === '/api/assistant' && method === 'GET') {
      return route.fulfill({ json: { assistant: null } });
    }
    if (pathname === '/api/assistant/dispatch-policy' && method === 'GET') {
      return route.fulfill({ json: { policy: { paused: false, revision: 1 } } });
    }
    if (pathname === '/api/assistant/routes' && method === 'GET') {
      return route.fulfill({ json: { routes: [], nextBeforeId: '' } });
    }
    if (pathname === '/api/inbox' && method === 'GET') {
      return route.fulfill({
        json: {
          interactions: [],
          deliveries: [
            {
              projectId: 'prj_paginated',
              taskId: 'ptk_seed_010',
              deliveryId: 'dlv_inbox_010',
              runId: 'run_inbox_010',
              title: 'Seeded Task 10',
              requirementVersion: 55,
              gitHead: 'abc1234',
            },
          ],
          unavailableRunIds: [],
          hasMoreRuns: false,
          hasMoreDeliveries: false,
        },
      });
    }
    if (pathname.endsWith('/presets') && method === 'GET') {
      return route.fulfill({ json: { presets: [] } });
    }
    if (pathname.endsWith('/messages') && method === 'GET') {
      return route.fulfill({ json: { messages: [] } });
    }
    if (pathname.endsWith('/events') && method === 'GET') {
      return route.fulfill({ json: { events: [], hasMoreBefore: false } });
    }
    if (pathname.endsWith('/prompts') && method === 'GET') {
      return route.fulfill({ json: { messages: [] } });
    }
    if (pathname.endsWith('/progress') && method === 'GET') {
      return route.fulfill({ json: { planItems: [] } });
    }
    if (pathname === '/api/auth/config' && method === 'GET') {
      return route.fulfill({ json: { registrationEnabled: false, turnstileSiteKey: '' } });
    }

    // --- Project Work API (8 real endpoints) ---
    if (pathname === '/api/projects' && method === 'GET') {
      const beforeId = url.searchParams.get('beforeId') || '';
      const page = paginateById(projects, beforeId);
      return route.fulfill({ json: { projects: page.items, nextBeforeId: page.nextBeforeId } });
    }

    if (pathname === '/api/projects' && method === 'POST') {
      const body = req.postDataJSON();
      assertAllowedKeys(body, ['name', 'description', 'agentId', 'cwd'], 'POST /api/projects');
      mutations.push({ method, pathname, body: structuredClone(body) });
      if (state.forceDirectoryUnavailable) {
        return errorJson(400, 'PROJECT_DIRECTORY_UNAVAILABLE', 'directory was not reported by the selected machine');
      }
      const name = String(body.name || '').trim();
      const description = String(body.description || '').trim();
      const agentId = String(body.agentId || '').trim();
      const cwd = String(body.cwd || '').trim();
      if (!name || !agentId || !cwd || !cwd.startsWith('/')) {
        return errorJson(400, 'BAD_PROJECT', 'a name, selected machine and reported absolute project directory are required');
      }
      const agent = agents.find((item) => item.id === agentId);
      if (!agent) {
        return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      }
      if (!(agent.workingDirs || []).includes(cwd)) {
        return errorJson(400, 'PROJECT_DIRECTORY_UNAVAILABLE', 'directory was not reported by the selected machine');
      }
      const created = {
        id: `prj_created_${seq++}`,
        name,
        description,
        agentId,
        cwd,
        createdAt: now + seq,
      };
      projects.unshift(created);
      requirementsByProject.set(created.id, []);
      tasksByProject.set(created.id, []);
      return route.fulfill({ status: 201, json: { project: structuredClone(created) } });
    }

    const archiveMatch = pathname.match(/^\/api\/projects\/([^/]+)\/archive$/);
    if (archiveMatch && method === 'POST') {
      assert.ok(!rawBody || rawBody.length === 0, `POST /api/projects/{id}/archive must send empty body, got: ${rawBody}`);
      const projectId = decodeURIComponent(archiveMatch[1]);
      mutations.push({ method, pathname, body: null });
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      if (!project.archivedAt) project.archivedAt = now + seq++;
      return route.fulfill({ status: 200, json: { project: structuredClone(project) } });
    }

    const createReqMatch = pathname.match(/^\/api\/projects\/([^/]+)\/requirements$/);
    if (createReqMatch && method === 'POST') {
      const projectId = decodeURIComponent(createReqMatch[1]);
      const body = req.postDataJSON();
      assertAllowedKeys(body, ['title', 'specification'], 'POST /api/projects/{id}/requirements');
      mutations.push({ method, pathname, body: structuredClone(body) });
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      if (project.archivedAt) return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      const title = String(body.title || '').trim();
      const specification = String(body.specification || '').trim();
      if (!title || !specification) {
        return errorJson(400, 'BAD_REQUIREMENT', 'a title and a specification are required');
      }
      const createdAt = now + seq++;
      const requirement = {
        id: `req_created_${seq++}`,
        projectId,
        title,
        currentVersion: 1,
        createdAt,
      };
      const revision = {
        requirementId: requirement.id,
        version: 1,
        specification,
        reason: '',
        affectedTaskIds: [],
        createdAt,
      };
      const reqList = requirementsByProject.get(projectId) || [];
      reqList.unshift(requirement);
      requirementsByProject.set(projectId, reqList);
      revisionsByRequirement.set(requirement.id, [revision]);
      return route.fulfill({ status: 201, json: { requirement: structuredClone(requirement), revision: structuredClone(revision) } });
    }

    const reviseReqMatch = pathname.match(/^\/api\/projects\/([^/]+)\/requirements\/([^/]+)\/revisions$/);
    if (reviseReqMatch && method === 'POST') {
      const projectId = decodeURIComponent(reviseReqMatch[1]);
      const reqId = decodeURIComponent(reviseReqMatch[2]);
      const body = req.postDataJSON();
      assertAllowedKeys(body, ['baseVersion', 'specification', 'reason', 'affectedTaskIds'], 'POST .../revisions');
      assert.ok(Array.isArray(body.affectedTaskIds), 'POST .../revisions must always send affectedTaskIds as an array');
      mutations.push({ method, pathname, body: structuredClone(body) });
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      if (project.archivedAt) return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      const reqList = requirementsByProject.get(projectId) || [];
      const requirement = reqList.find((item) => item.id === reqId);
      if (!requirement) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      const specification = String(body.specification || '').trim();
      const reason = String(body.reason || '').trim();
      if (!Number.isInteger(body.baseVersion) || body.baseVersion < 1 || !specification || !reason) {
        return errorJson(400, 'BAD_REVISION', 'supply the base version, specification, reason and an explicit list of affected tasks');
      }
      if (body.baseVersion !== requirement.currentVersion) {
        return errorJson(409, 'REVISION_CONFLICT', 'the requirement has a newer version');
      }
      const tasks = tasksByProject.get(projectId) || [];
      for (const taskId of body.affectedTaskIds) {
        const task = tasks.find((item) => item.id === taskId && item.requirementId === reqId);
        if (!task) {
          return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
        }
      }
      const nextVersion = requirement.currentVersion + 1;
      const createdAt = now + seq++;
      const revision = {
        requirementId: reqId,
        version: nextVersion,
        specification,
        reason,
        affectedTaskIds: [...body.affectedTaskIds],
        createdAt,
      };
      requirement.currentVersion = nextVersion;
      const revList = revisionsByRequirement.get(reqId) || [];
      revList.unshift(revision);
      revisionsByRequirement.set(reqId, revList);
      for (const taskId of body.affectedTaskIds) {
        const task = tasks.find((item) => item.id === taskId);
        task.requirementVersion = nextVersion;
        task.status = 'needs_review';
        task.updatedAt = createdAt;
      }
      return route.fulfill({ status: 201, json: { revision: structuredClone(revision) } });
    }

    const getReqMatch = pathname.match(/^\/api\/projects\/([^/]+)\/requirements\/([^/]+)$/);
    if (getReqMatch && method === 'GET') {
      const projectId = decodeURIComponent(getReqMatch[1]);
      const reqId = decodeURIComponent(getReqMatch[2]);
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      const requirement = (requirementsByProject.get(projectId) || []).find((item) => item.id === reqId);
      if (!requirement) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      const rawBefore = url.searchParams.get('beforeVersion');
      let beforeVersion = 0;
      if (rawBefore !== null && rawBefore !== '') {
        beforeVersion = Number(rawBefore);
        if (!Number.isInteger(beforeVersion) || beforeVersion < 1) {
          return errorJson(400, 'BAD_CURSOR', 'beforeVersion must be a positive integer');
        }
      }
      const page = paginateRevisions(revisionsByRequirement.get(reqId) || [], beforeVersion);
      return route.fulfill({
        json: {
          requirement: structuredClone(requirement),
          revisions: page.revisions,
          nextBeforeVersion: page.nextBeforeVersion,
        },
      });
    }

    const createTaskMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks$/);
    if (createTaskMatch && method === 'POST') {
      const projectId = decodeURIComponent(createTaskMatch[1]);
      const body = req.postDataJSON();
      assertAllowedKeys(body, ['title', 'goal', 'requirementId'], 'POST /api/projects/{id}/tasks');
      mutations.push({ method, pathname, body: structuredClone(body) });
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      if (project.archivedAt) return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      const title = String(body.title || '').trim();
      const goal = String(body.goal || '').trim();
      const reqId = typeof body.requirementId === 'string' ? body.requirementId.trim() : '';
      if (!title || !goal) {
        return errorJson(400, 'BAD_TASK', 'a title and a task goal are required');
      }
      let requirementVersion;
      if (reqId) {
        const requirement = (requirementsByProject.get(projectId) || []).find((item) => item.id === reqId);
        if (!requirement) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
        requirementVersion = requirement.currentVersion;
      }
      const createdAt = now + seq++;
      const task = {
        id: `ptk_created_${seq++}`,
        projectId,
        ...(reqId ? { requirementId: reqId, requirementVersion } : {}),
        title,
        goal,
        status: 'ready',
        createdAt,
        updatedAt: createdAt,
      };
      const list = tasksByProject.get(projectId) || [];
      list.unshift(task);
      tasksByProject.set(projectId, list);
      return route.fulfill({ status: 201, json: { task: structuredClone(task) } });
    }

    const getTaskExecutionMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/);
    if (getTaskExecutionMatch && method === 'GET') {
      const projectId = decodeURIComponent(getTaskExecutionMatch[1]);
      const taskId = decodeURIComponent(getTaskExecutionMatch[2]);
      const project = findProject(projectId);
      const task = (tasksByProject.get(projectId) || []).find((item) => item.id === taskId);
      if (!project || !task) {
        return errorJson(404, 'NOT_FOUND', 'not found');
      }
      const isInboxTask = task.id === 'ptk_seed_010';
      return route.fulfill({
        json: {
          task: {
            id: task.id,
            projectId: task.projectId,
            title: task.title,
            goal: task.goal,
            requirementId: task.requirementId || '',
            requirementVersion: task.requirementVersion ?? 0,
            archived: Boolean(project.archivedAt),
            runId: isInboxTask ? 'run_inbox_010' : '',
            runRequirementVersion: task.requirementVersion ?? 0,
            lastPromptSeq: isInboxTask ? 1 : 0,
            deliveryCandidate: isInboxTask
              ? {
                  gitHead: 'a'.repeat(40),
                  promptSeq: 1,
                  requirementVersion: task.requirementVersion ?? 1,
                  evidenceSeq: 5,
                }
              : null,
            ...(isInboxTask ? { runStatus: 'completed' } : {}),
          },
        },
      });
    }

    const listTaskDeliveriesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries$/);
    if (listTaskDeliveriesMatch && method === 'GET') {
      const projectId = decodeURIComponent(listTaskDeliveriesMatch[1]);
      const taskId = decodeURIComponent(listTaskDeliveriesMatch[2]);
      const project = findProject(projectId);
      const task = (tasksByProject.get(projectId) || []).find((item) => item.id === taskId);
      if (!project || !task) {
        return errorJson(404, 'NOT_FOUND', 'not found');
      }
      if (taskId === 'ptk_seed_010') {
        return route.fulfill({
          json: {
            deliveries: [
              {
                id: 'dlv_inbox_010',
                taskId: 'ptk_seed_010',
                runId: 'run_inbox_010',
                promptSeq: 1,
                requirementVersion: task.requirementVersion ?? 1,
                evidenceSeq: 5,
                gitHead: 'a'.repeat(40),
                sourceDigest: 'b'.repeat(64),
                commands: [{ eventSeq: 4, command: 'go test ./...', exitCode: 0 }],
                createdAt: now - 120,
              },
            ],
            nextBeforeId: '',
          },
        });
      }
      return route.fulfill({ json: { deliveries: [], nextBeforeId: '' } });
    }

    const listKnowledgeCandidatesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/knowledge-candidates$/);
    if (listKnowledgeCandidatesMatch && method === 'GET') {
      return route.fulfill({ json: { candidates: [], nextBeforeId: '' } });
    }

    const getProjectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (getProjectMatch && method === 'GET') {
      const projectId = decodeURIComponent(getProjectMatch[1]);
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      const reqPage = paginateById(requirementsByProject.get(projectId) || [], url.searchParams.get('requirementBeforeId') || '');
      const taskPage = paginateById(tasksByProject.get(projectId) || [], url.searchParams.get('taskBeforeId') || '');
      return route.fulfill({
        json: {
          project: structuredClone(project),
          requirements: reqPage.items,
          tasks: taskPage.items,
          nextRequirementBeforeId: reqPage.nextBeforeId,
          nextTaskBeforeId: taskPage.nextBeforeId,
        },
      });
    }

    assert.equal(method, 'GET', `unexpected mutation against unmocked endpoint: ${method} ${pathname}`);
    return route.fulfill({ json: {} });
  }

  return {
    agents,
    projects,
    requirementsByProject,
    revisionsByRequirement,
    tasksByProject,
    requests,
    mutations,
    state,
    injectRemoteRevision,
    handleRoute,
  };
}

// Strict honesty audit: verify zero fake git worktree/branch, cross-machine sync,
// unarchive, or edit/delete-task controls exist in the Work DOM.
async function auditStrictHonesty(page, scopeSelector = '[data-testid="work-workspace"]') {
  const result = await page.evaluate((sel) => {
    const root = document.querySelector(sel) || document.body;
    const interactive = Array.from(root.querySelectorAll('button, a, [role="button"], [role="menuitem"]'));
    const forbiddenPatterns = [
      { label: 'git-worktree', re: /\b(worktree|checkout branch|create branch|switch branch|git push|git merge|工作树|切换分支)\b/i },
      { label: 'cross-machine', re: /\b(sync machine|cross-machine|migrate machine|跨机器|同步到其他机器)\b/i },
      { label: 'unarchive', re: /\b(unarchive|restore project|取消归档|恢复项目)\b/i },
      { label: 'delete-project-or-task', re: /\b(delete project|delete task|edit task|删除项目|删除任务|编辑任务)\b/i },
    ];
    const violations = [];
    for (const el of interactive) {
      const text = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.trim();
      if (!text) continue;
      for (const { label, re } of forbiddenPatterns) {
        if (re.test(text)) {
          violations.push({ label, text });
        }
      }
    }
    const workspaceText = (root.innerText || '').trim();
    const leakedAgentWord = /\bAgents?\b/.test(workspaceText);
    return { violations, leakedAgentWord };
  }, scopeSelector);
  assert.deepEqual(
    result.violations,
    [],
    `Strict honesty audit failed — forbidden fake controls found: ${JSON.stringify(result.violations)}`,
  );
  assert.equal(result.leakedAgentWord, false, 'Work UI must use "Machine / 机器" terminology, never "Agent"');
}

async function assertNoHorizontalOverflow(page, label) {
  const dims = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  assert.ok(
    dims.docScrollWidth <= dims.innerWidth + 1 && dims.bodyScrollWidth <= dims.innerWidth + 1,
    `${label}: horizontal overflow detected: ${JSON.stringify(dims)}`,
  );
  return dims;
}

async function auditDesktopLayout(page, label, { expectSidebarVisible, expectInspectorVisible, minMainWidth }) {
  await assertNoHorizontalOverflow(page, label);
  const geom = await page.evaluate(() => {
    const rectOf = (el) => {
      if (!el) return null;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      sidebar: rectOf(document.querySelector('#work-projects-drawer')),
      main: rectOf(document.querySelector('.work-main-pane')),
      inspector:
        rectOf(document.querySelector('#work-requirement-inspector-surface')) ||
        rectOf(document.querySelector('#work-task-inspector-surface')),
    };
  });
  assert.ok(geom.main, `${label}: main pane must be visible`);
  assert.ok(geom.main.width >= minMainWidth, `${label}: main pane width ${geom.main.width} < ${minMainWidth}: ${JSON.stringify(geom)}`);
  if (expectSidebarVisible) {
    assert.ok(geom.sidebar, `${label}: sidebar expected visible: ${JSON.stringify(geom)}`);
    assert.ok(geom.sidebar.right <= geom.main.left + 1, `${label}: sidebar overlaps main pane: ${JSON.stringify(geom)}`);
  } else {
    assert.equal(geom.sidebar, null, `${label}: sidebar expected collapsed/hidden: ${JSON.stringify(geom)}`);
  }
  if (expectInspectorVisible) {
    assert.ok(geom.inspector, `${label}: inspector expected visible: ${JSON.stringify(geom)}`);
    assert.ok(geom.main.right <= geom.inspector.left + 1, `${label}: main pane overlaps inspector: ${JSON.stringify(geom)}`);
  }
  return geom;
}

async function auditMobileTouchAndInputs(page, label) {
  const report = await page.evaluate(() => {
    const isVisible = (el) => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const root = document.querySelector('[data-testid="work-workspace"]') || document.body;
    const smallButtons = [];
    let checkedButtons = 0;
    for (const el of root.querySelectorAll('button, [role="button"]')) {
      if (!isVisible(el)) continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      checkedButtons += 1;
      const rect = el.getBoundingClientRect();
      if (rect.height < 47.5) {
        smallButtons.push({
          text: (el.textContent || el.getAttribute('aria-label') || el.getAttribute('data-testid') || '').trim().slice(0, 60),
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
        });
      }
    }
    const smallInputs = [];
    let checkedInputs = 0;
    for (const el of document.querySelectorAll('input, textarea, select')) {
      if (!isVisible(el)) continue;
      if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'hidden') continue;
      checkedInputs += 1;
      const fontSize = parseFloat(window.getComputedStyle(el).fontSize);
      if (fontSize < 15.9) {
        smallInputs.push({
          tag: el.tagName.toLowerCase(),
          name: el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.id || '',
          fontSize,
        });
      }
    }
    return { checkedButtons, smallButtons, checkedInputs, smallInputs };
  });
  assert.ok(report.checkedButtons > 0, `${label}: expected visible interactive buttons`);
  assert.deepEqual(report.smallButtons, [], `${label}: visible interactive buttons below 48px height: ${JSON.stringify(report.smallButtons)}`);
  assert.deepEqual(report.smallInputs, [], `${label}: visible text inputs/selects below 16px fontSize: ${JSON.stringify(report.smallInputs)}`);
  return report;
}

async function countVisibleDialogs(page) {
  return page.evaluate(() => {
    return Array.from(document.querySelectorAll('[role="dialog"]')).filter((el) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    }).length;
  });
}

async function main() {
  const screenshotDir = process.env.PROJECT_WORK_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

  let frontendServer = null;
  let baseURL = process.env.PROJECT_WORK_TEST_URL;
  if (baseURL) {
    assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname), 'PROJECT_WORK_TEST_URL must be a local origin');
  } else if (process.env.TEST_STATIC_DIR) {
    frontendServer = await startStaticServer(process.env.TEST_STATIC_DIR);
    baseURL = frontendServer.url;
  } else {
    frontendServer = await startViteDevServer();
    baseURL = frontendServer.url;
  }

  const executablePath = resolveExecutablePath();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
  });

  const fixture = createFixtureBackend();
  const pageErrors = [];
  const unexpectedConsoleErrors = [];
  let expectedHttpStatuses = new Set();

  const withExpectedHttpStatuses = async (statuses, fn) => {
    const prev = expectedHttpStatuses;
    expectedHttpStatuses = new Set(statuses);
    try {
      return await fn();
    } finally {
      expectedHttpStatuses = prev;
    }
  };

  const attachObservers = (page) => {
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const match = text.match(/Failed to load resource: the server responded with a status of (\d{3})\b/);
      if (match && expectedHttpStatuses.has(Number(match[1]))) {
        return;
      }
      unexpectedConsoleErrors.push(text);
    });
  };

  const saveShot = async (page, filename) => {
    if (!screenshotDir) return;
    await page.screenshot({ path: path.join(screenshotDir, filename), fullPage: false });
  };

  const measurements = {};
  let activePage = null;

  try {
    // --- DESKTOP CONTEXT ---
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    activePage = page;
    page.setDefaultTimeout(20000);
    attachObservers(page);

    await page.addInitScript(() => {
      localStorage.setItem('codexBridge.language', 'en');
      localStorage.setItem('codexBridge.theme', 'light');
    });
    await page.route('**/api/**', (route) => fixture.handleRoute(route));
    await page.routeWebSocket('**/ws/**', (ws) => ws.onMessage(() => {}));

    // 1. Navigation & Non-regression: Chat (/) -> Work (/work) -> Orchestrate (/orchestrate) -> Work (/work) -> Chat (/) -> Work (/work)
    await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('sidebar-work-btn').waitFor({ state: 'visible' });
    await page.getByTestId('workspace-work-btn').waitFor({ state: 'visible' });
    await page.getByTestId('sidebar-work-btn').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/work');

    await page.getByTestId('work-surface-orchestration').click();
    await page.getByTestId('orchestration-work-btn').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/orchestrate');
    await page.getByTestId('orchestration-work-btn').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/work');

    await page.getByTestId('work-surface-chat').click();
    await page.getByTestId('workspace-work-btn').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/');
    await page.getByTestId('workspace-work-btn').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/work');

    // Navigate from Work -> Action Inbox (/inbox) via sidebar link, then back via Delivery deep link & /work nav!
    await page.getByTestId('work-nav-inbox').waitFor({ state: 'visible' });
    await page.getByTestId('work-nav-inbox').click();
    await page.getByTestId('inbox-summary-strip').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/inbox');
    await page.getByTestId('inbox-nav-work').waitFor({ state: 'visible' });
    await page.getByTestId('inbox-nav-work').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/work');
    console.log('[pass] 1. Navigation & non-regression (/ <-> /work <-> /orchestrate <-> /inbox)');

    // 2. Pagination cursors: Projects (>50), Requirements (>50), Tasks (>50), Requirement Revisions (>50)
    await page.getByTestId('work-project-filter-all').click();
    const projectItems = page.locator('[data-testid="work-project-list"] [data-project-id]');
    await waitUntil(async () => (await projectItems.count()) === 50, 'expected initial 50 projects loaded');
    await page.getByTestId('work-load-more-projects-btn').click();
    await waitUntil(async () => (await projectItems.count()) === 56, 'expected 56 projects after Load more');
    const uniqueProjectIds = await projectItems.evaluateAll((els) => new Set(els.map((el) => el.getAttribute('data-project-id'))).size);
    assert.equal(uniqueProjectIds, 56, 'project pagination must append without duplicates');
    assert.ok(
      fixture.requests.some((r) => r.method === 'GET' && r.pathname === '/api/projects' && r.search.includes('beforeId=')),
      'expected GET /api/projects?beforeId=... request',
    );
    assert.equal(await page.getByTestId('work-load-more-projects-btn').count(), 0, 'Load more projects should hide once exhausted');

    // Open prj_paginated -> test independent requirementBeforeId & taskBeforeId pagination
    await page.getByTestId('work-project-item-prj_paginated').click();
    const reqItems = page.locator('[data-testid="work-requirements-list"] [data-requirement-id]');
    const taskItems = page.locator('[data-testid="work-tasks-list"] [data-task-id]');
    await waitUntil(async () => (await reqItems.count()) === 50 && (await taskItems.count()) === 50, 'expected 50 reqs + 50 tasks initially');

    await page.getByTestId('work-load-more-requirements-btn').click();
    await waitUntil(async () => (await reqItems.count()) === 55, 'expected 55 requirements after Load more requirements');
    assert.equal(await taskItems.count(), 50, 'Load more requirements must preserve already-loaded tasks');
    assert.ok(
      fixture.requests.some((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_paginated' && r.search.includes('requirementBeforeId=')),
      'expected requirementBeforeId query',
    );

    await page.getByTestId('work-load-more-tasks-btn').click();
    await waitUntil(async () => (await taskItems.count()) === 55, 'expected 55 tasks after Load more tasks');
    assert.equal(await reqItems.count(), 55, 'Load more tasks must preserve already-loaded 55 requirements');
    assert.ok(
      fixture.requests.some((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_paginated' && r.search.includes('taskBeforeId=')),
      'expected taskBeforeId query',
    );

    // Open req_deep -> test beforeVersion pagination (>50 revisions)
    await page.getByTestId('work-requirement-item-req_deep').click();
    await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
    const revCards = page.locator('[data-testid="work-revision-history"] article[data-testid^="work-revision-card-v"]');
    await waitUntil(async () => (await revCards.count()) === 50, 'expected 50 revisions initially');
    await page.getByTestId('work-load-older-versions-btn').click();
    await waitUntil(async () => (await revCards.count()) === 55, 'expected 55 revisions after Load older versions');
    await page.getByTestId('work-revision-card-v1').waitFor({ state: 'visible' });
    assert.ok(
      fixture.requests.some((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_paginated/requirements/req_deep' && r.search.includes('beforeVersion=6')),
      'expected beforeVersion=6 cursor query',
    );
    assert.equal(await page.getByTestId('work-load-older-versions-btn').count(), 0);
    console.log('[pass] 2. Pagination cursors (projects, requirements, tasks, requirement revisions)');

    // 3. Machines, reported dirs, offline machine, 0-dir machine, & 400 PROJECT_DIRECTORY_UNAVAILABLE
    await page.getByTestId('work-new-project-btn').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'visible' });

    // Machine with 0 reported dirs -> blocked with clear hint
    await page.getByTestId('work-create-project-machine').selectOption('agent-nodirs');
    await page.getByTestId('work-no-reported-dirs-hint').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-create-project-submit').isDisabled(), true, 'machine with 0 dirs must block submission');

    // Offline machine with recorded reported dir -> selectable + creates project!
    await page.getByTestId('work-create-project-machine').selectOption('agent-offline');
    await page.getByTestId('work-offline-machine-hint').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-create-project-cwd').inputValue(), '/srv/repos/offline-archive');
    assert.equal(await page.getByTestId('work-create-project-submit').isDisabled(), false, 'offline machine with recorded dir must be selectable');
    await page.getByTestId('work-create-project-name').fill('Offline Archive Verification');
    await page.getByTestId('work-create-project-description').fill('Bound to offline machine reported dir.');
    await page.getByTestId('work-create-project-submit').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-project-header').getByText('Offline Archive Verification', { exact: true }).waitFor();

    // Online machine with 400 PROJECT_DIRECTORY_UNAVAILABLE -> preserves form input, then succeeds!
    await page.getByTestId('work-new-project-btn').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-create-project-machine').selectOption('agent-online');
    await page.getByTestId('work-create-project-cwd').selectOption('/srv/repos/proof-beta');
    await page.getByTestId('work-create-project-name').fill('Kernel Proof Workspace');
    await page.getByTestId('work-create-project-description').fill('Main formal verification project.');
    fixture.state.forceDirectoryUnavailable = true;
    await withExpectedHttpStatuses([400], async () => {
      await page.getByTestId('work-create-project-submit').click();
      await page.getByTestId('work-create-project-error').waitFor({ state: 'visible' });
    });
    // Assert form inputs are preserved after 400 error!
    assert.equal(await page.getByTestId('work-create-project-name').inputValue(), 'Kernel Proof Workspace');
    assert.equal(await page.getByTestId('work-create-project-description').inputValue(), 'Main formal verification project.');
    assert.equal(await page.getByTestId('work-create-project-machine').inputValue(), 'agent-online');
    assert.equal(await page.getByTestId('work-create-project-cwd').inputValue(), '/srv/repos/proof-beta');

    fixture.state.forceDirectoryUnavailable = false;
    await page.getByTestId('work-create-project-submit').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-project-header').getByText('Kernel Proof Workspace', { exact: true }).waitFor();
    const activeProjectId = new URL(page.url()).pathname.split('/')[3];
    assert.ok(activeProjectId.startsWith('prj_created_'), `expected created project id in URL, got ${page.url()}`);
    console.log('[pass] 3. Machines, reported dirs, offline machine, 0-dir block & 400 preservation');

    // 4. Requirements & Tasks (v1, linked tasks 1 & 2, standalone task 3, v2 selective reopen, v3 empty [])
    await page.getByTestId('work-create-requirement-btn').click();
    await page.getByTestId('work-create-requirement-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-create-requirement-title').fill('Invariant Preservation Contract');
    await page.getByTestId('work-create-requirement-spec').fill('Specification v1: Every transition preserves safety invariant S0.');
    await page.getByTestId('work-create-requirement-submit').click();
    await page.getByTestId('work-create-requirement-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
    const reqId = new URL(page.url()).pathname.split('/')[5];
    assert.ok(reqId.startsWith('req_created_'), `expected created requirement id in URL, got ${page.url()}`);
    await page.getByTestId(`work-requirement-version-${reqId}`).getByText('v1', { exact: true }).waitFor();

    // Create Task 1 (linked to requirement)
    await page.getByTestId('work-create-task-btn').click();
    await page.getByTestId('work-create-task-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-create-task-requirement').selectOption(reqId);
    await page.getByTestId('work-create-task-bind-hint').getByText('v1', { exact: true }).waitFor();
    await page.getByTestId('work-create-task-title').fill('Prove Lemma Alpha');
    await page.getByTestId('work-create-task-goal').fill('Discharge induction base and step for Alpha.');
    await page.getByTestId('work-create-task-submit').click();
    await page.getByTestId('work-create-task-dialog').waitFor({ state: 'detached' });

    // Create Task 2 (linked to requirement)
    await page.getByTestId('work-create-task-btn').click();
    await page.getByTestId('work-create-task-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-create-task-requirement').selectOption(reqId);
    await page.getByTestId('work-create-task-title').fill('Prove Lemma Beta');
    await page.getByTestId('work-create-task-goal').fill('Discharge side-condition for Beta.');
    await page.getByTestId('work-create-task-submit').click();
    await page.getByTestId('work-create-task-dialog').waitFor({ state: 'detached' });

    // Create Task 3 (standalone maintenance task — NO requirementId sent!)
    const mutationsBeforeStandalone = fixture.mutations.length;
    await page.getByTestId('work-create-task-btn').click();
    await page.getByTestId('work-create-task-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-create-task-requirement').selectOption('');
    await page.getByTestId('work-create-task-title').fill('Cleanup CI Cache');
    await page.getByTestId('work-create-task-goal').fill('Standalone maintenance unrelated to any requirement.');
    await page.getByTestId('work-create-task-submit').click();
    await page.getByTestId('work-create-task-dialog').waitFor({ state: 'detached' });

    const standalonePost = fixture.mutations.slice(mutationsBeforeStandalone).find((m) => m.pathname.endsWith('/tasks'));
    assert.ok(standalonePost, 'expected standalone task POST mutation');
    assert.equal('requirementId' in standalonePost.body, false, 'standalone task POST must omit requirementId key');

    const createdTasks = fixture.tasksByProject.get(activeProjectId);
    const task1 = createdTasks.find((t) => t.title === 'Prove Lemma Alpha');
    const task2 = createdTasks.find((t) => t.title === 'Prove Lemma Beta');
    const task3 = createdTasks.find((t) => t.title === 'Cleanup CI Cache');
    assert.ok(task1 && task2 && task3, 'all 3 created tasks must exist in fixture store');

    await page.getByTestId(`work-task-standalone-${task3.id}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`work-task-status-${task1.id}`).getAttribute('data-task-status'), 'ready');
    assert.equal(await page.getByTestId(`work-task-status-${task2.id}`).getAttribute('data-task-status'), 'ready');
    assert.equal(await page.getByTestId(`work-task-status-${task3.id}`).getAttribute('data-task-status'), 'ready');

    // Submit revision v2 with affectedTaskIds: [task1.id]
    await page.getByTestId('work-revision-spec-input').fill('Specification v2: Strengthen invariant to S1 for Alpha.');
    await page.getByTestId('work-revision-reason-input').fill('Tighten Alpha boundary condition');
    await page.getByTestId(`work-revision-task-checkbox-${task1.id}`).check();
    // Standalone task3 must NOT appear in the requirement's affected task checklist!
    assert.equal(await page.getByTestId(`work-revision-task-checkbox-${task3.id}`).count(), 0, 'standalone task must not be listed in affected tasks');
    await page.getByTestId('work-revision-submit-btn').click();
    await page.getByTestId('work-revision-card-v2').waitFor({ state: 'visible' });

    await waitUntil(async () => (await page.getByTestId(`work-task-status-${task1.id}`).getAttribute('data-task-status')) === 'needs_review');
    await page.getByTestId(`work-task-version-${task1.id}`).getByText('v2', { exact: true }).waitFor();
    assert.equal(await page.getByTestId(`work-task-status-${task2.id}`).getAttribute('data-task-status'), 'ready');
    await page.getByTestId(`work-task-version-${task2.id}`).getByText('v1', { exact: true }).waitFor();
    await page.getByTestId(`work-task-prior-version-${task2.id}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`work-task-status-${task3.id}`).getAttribute('data-task-status'), 'ready');

    // Submit revision v3 with affectedTaskIds: [] (explicitly keeps ALL tasks on existing versions!)
    const mutationsBeforeV3 = fixture.mutations.length;
    await page.getByTestId('work-revision-spec-input').fill('Specification v3: Clarify prose notation without invalidating proofs.');
    await page.getByTestId('work-revision-reason-input').fill('Editorial clarification only');
    await page.getByTestId('work-revision-clear-all-tasks').click();
    await page.getByTestId('work-revision-submit-btn').click();
    await page.getByTestId('work-revision-card-v3').waitFor({ state: 'visible' });

    const v3Mutation = fixture.mutations.slice(mutationsBeforeV3).find((m) => m.pathname.endsWith('/revisions'));
    assert.ok(v3Mutation, 'expected v3 revision POST');
    assert.deepEqual(v3Mutation.body.affectedTaskIds, [], 'v3 revision must explicitly send affectedTaskIds: []');
    assert.equal(v3Mutation.body.baseVersion, 2);

    // Confirm all tasks stayed on their prior versions after v3 ([])
    assert.equal(await page.getByTestId(`work-task-status-${task1.id}`).getAttribute('data-task-status'), 'needs_review');
    await page.getByTestId(`work-task-version-${task1.id}`).getByText('v2', { exact: true }).waitFor();
    assert.equal(await page.getByTestId(`work-task-status-${task2.id}`).getAttribute('data-task-status'), 'ready');
    await page.getByTestId(`work-task-version-${task2.id}`).getByText('v1', { exact: true }).waitFor();
    assert.equal(await page.getByTestId(`work-task-status-${task3.id}`).getAttribute('data-task-status'), 'ready');

    // Inspect immutable v1, v2, v3 history cards
    await page.getByTestId('work-revision-card-v1').getByText('Specification v1: Every transition preserves safety invariant S0.').waitFor();
    await page.getByTestId('work-revision-card-v2').getByText('Tighten Alpha boundary condition').waitFor();
    await page.getByTestId('work-revision-card-v2').getByText('Prove Lemma Alpha').waitFor();
    await page.getByTestId('work-revision-card-v3').getByText('Editorial clarification only').waitFor();
    await page.getByTestId('work-revision-card-v3').getByText('No tasks reopened (kept prior versions)').waitFor();
    console.log('[pass] 4. Requirements, linked/standalone tasks, selective v2 reopen & explicit [] v3');

    // 5. Revision Conflict (409 REVISION_CONFLICT): preserve draft -> load latest -> rebase -> resubmit
    await page.getByTestId('work-revision-spec-input').fill('Specification v4-draft: Local user draft expecting rebase.');
    await page.getByTestId('work-revision-reason-input').fill('Local user conflict reason');
    await page.getByTestId(`work-revision-task-checkbox-${task2.id}`).check();

    // Inject concurrent remote v4 while composer is anchored on baseVersion 3 (updating task1 from v2 -> v4!)
    fixture.injectRemoteRevision(activeProjectId, reqId, {
      specification: 'Specification v4-remote: Concurrent teammate edit.',
      reason: 'Remote concurrent update',
      affectedTaskIds: [task1.id],
    });

    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-revision-submit-btn').click();
      await page.getByTestId('work-revision-conflict-banner').waitFor({ state: 'visible' });
    });

    // Verify user draft (spec, reason, checked task2) is PRESERVED verbatim!
    assert.equal(await page.getByTestId('work-revision-spec-input').inputValue(), 'Specification v4-draft: Local user draft expecting rebase.');
    assert.equal(await page.getByTestId('work-revision-reason-input').inputValue(), 'Local user conflict reason');
    assert.equal(await page.getByTestId(`work-revision-task-checkbox-${task2.id}`).isChecked(), true);

    // Load latest version -> verify remote v4 appears AND task1 version refreshes from v2 -> v4 -> rebase -> resubmit -> succeeds as v5!
    await page.getByTestId('work-conflict-load-latest-btn').click();
    await page.getByTestId('work-conflict-latest-preview').waitFor({ state: 'visible' });
    await page.getByTestId('work-conflict-latest-preview').getByText('Remote concurrent update').waitFor();
    await page.getByTestId(`work-task-version-${task1.id}`).getByText('v4', { exact: true }).waitFor();
    // Verify composer checklist row for task1 also refreshed to v4
    await page.locator(`label:has([data-testid="work-revision-task-checkbox-${task1.id}"])`).getByText('v4', { exact: true }).waitFor();
    await page.getByTestId('work-conflict-rebase-btn').click();
    await page.getByTestId('work-revision-base-version').getByText('Based on v4').waitFor();
    // Draft still intact after rebase!
    assert.equal(await page.getByTestId('work-revision-spec-input').inputValue(), 'Specification v4-draft: Local user draft expecting rebase.');
    assert.equal(await page.getByTestId('work-revision-reason-input').inputValue(), 'Local user conflict reason');
    assert.equal(await page.getByTestId(`work-revision-task-checkbox-${task2.id}`).isChecked(), true);

    await page.getByTestId('work-revision-submit-btn').click();
    await page.getByTestId('work-revision-card-v5').waitFor({ state: 'visible' });
    await waitUntil(async () => (await page.getByTestId(`work-task-status-${task2.id}`).getAttribute('data-task-status')) === 'needs_review');
    await page.getByTestId(`work-task-version-${task2.id}`).getByText('v5', { exact: true }).waitFor();
    await page.getByTestId(`work-task-version-${task1.id}`).getByText('v4', { exact: true }).waitFor();
    console.log('[pass] 5. 409 REVISION_CONFLICT draft preservation, load latest (incl. task refresh), rebase & resubmit');

    // 6. Strict Honesty Audit + Bilingual (en/zh) + Theme (light/dark) + Desktop 1440x900 & 1024x768 Geometry
    await auditStrictHonesty(page);
    measurements.desktop1440 = await auditDesktopLayout(page, 'desktop 1440x900', {
      expectSidebarVisible: true,
      expectInspectorVisible: true,
      minMainWidth: 600,
    });
    // English surface switcher buttons (all 5 surfaces) must not truncate labels on 1440px desktop
    const switcherItems = await page.evaluate(() => {
      return ['work-surface-assistant', 'work-surface-chat', 'work-surface-orchestration', 'work-surface-work', 'work-nav-inbox']
        .map((id) => {
          const span = document.querySelector(`[data-testid="${id}"] span`);
          return span
            ? { id, text: span.textContent, scrollWidth: span.scrollWidth, clientWidth: span.clientWidth }
            : { id, missing: true };
        });
    });
    const missingSwitcher = switcherItems.filter((item) => item.missing);
    assert.deepEqual(missingSwitcher, [], `missing desktop surface switcher buttons: ${JSON.stringify(missingSwitcher)}`);
    const switcherOverflow = switcherItems.filter((item) => item.scrollWidth > item.clientWidth + 1);
    assert.deepEqual(switcherOverflow, [], `desktop surface switcher label truncated: ${JSON.stringify(switcherOverflow)}`);
    await saveShot(page, 'fixture-desktop-1440-light.png');

    // Switch to dark mode + zh: MUST preserve all 58 loaded projects without redundant refetches!
    const projectCountBeforeLangToggle = await projectItems.count();
    assert.equal(projectCountBeforeLangToggle, 58, 'expected 58 loaded projects before language toggle');
    const requestsBeforeLangToggle = fixture.requests.length;
    await page.getByTestId('work-theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), true, 'dark class should be toggled on');
    await page.getByTestId('work-lang-toggle').click();
    await page.getByTestId('work-project-header').getByText('归档项目', { exact: true }).waitFor();
    await page.waitForTimeout(250);
    assert.equal(
      await projectItems.count(),
      projectCountBeforeLangToggle,
      'toggling language must preserve all loaded paginated projects',
    );
    assert.equal(
      fixture.requests.length,
      requestsBeforeLangToggle,
      `toggling language must not trigger redundant API refetches: ${JSON.stringify(fixture.requests.slice(requestsBeforeLangToggle))}`,
    );
    await auditStrictHonesty(page);
    await saveShot(page, 'fixture-desktop-1440-dark-zh.png');

    // Switch back to en + light for remaining checks
    await page.getByTestId('work-lang-toggle').click();
    await page.getByTestId('work-theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), false);
    await page.getByTestId('work-project-header').getByText('Archive project', { exact: true }).waitFor();

    // Compact desktop 1024x768: sidebar auto-yields when inspector is open, center pane stays readable without overlap
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitUntil(async () => {
      const hidden = await page.evaluate(() => window.getComputedStyle(document.querySelector('#work-projects-drawer')).display === 'none');
      return hidden;
    }, 'compact desktop 1024x768 should auto-collapse sidebar when inspector is open');
    measurements.desktop1024 = await auditDesktopLayout(page, 'desktop 1024x768', {
      expectSidebarVisible: false,
      expectInspectorVisible: true,
      minMainWidth: 500,
    });
    await saveShot(page, 'fixture-desktop-1024-compact.png');

    // Return to 1440x900 for Archive + 404 checks
    await page.setViewportSize({ width: 1440, height: 900 });

    // 7. Archive & Read-only
    await page.getByTestId('work-archive-project-btn').click();
    await page.getByTestId('work-archive-project-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-archive-confirm-btn').click();
    await page.getByTestId('work-archive-project-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-archived-banner').waitFor({ state: 'visible' });
    await page.getByTestId('work-project-status-badge').getByText('Archived', { exact: true }).waitFor();
    await page.getByTestId('work-inspector-archived-notice').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-archive-project-btn').count(), 0, 'Archive button must be hidden after archiving');
    assert.equal(await page.getByTestId('work-create-requirement-btn').count(), 0, 'Create requirement button must be hidden when archived');
    assert.equal(await page.getByTestId('work-create-task-btn').count(), 0, 'Create task button must be hidden when archived');
    assert.equal(await page.getByTestId('work-revision-form').count(), 0, 'Revision composer must be hidden when archived');
    // Immutable history remains readable!
    await page.getByTestId('work-revision-card-v5').waitFor({ state: 'visible' });
    await page.getByTestId('work-revision-card-v1').waitFor({ state: 'visible' });
    await auditStrictHonesty(page);
    await saveShot(page, 'fixture-desktop-1440-archived.png');
    console.log('[pass] 6-7. Honesty audit, en/zh + light/dark, 1440/1024 geometry & Archive read-only');

    // 8. 404 Not Found
    await withExpectedHttpStatuses([404], async () => {
      await page.goto(`${baseURL}/work/projects/prj_missing`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('work-project-not-found').waitFor({ state: 'visible' });
    });
    await page.getByTestId('work-back-to-work-btn').click();
    assert.equal(new URL(page.url()).pathname, '/work');
    console.log('[pass] 8. 404 Not Found renders cleanly and returns to /work');

    // 8b. Delivery -> Project Task Deep Link (1440x900 + compact 1024x768, stale filter reset, scroll, page-2 banner & hard reload)
    // Open prj_paginated, apply a stale filter ('standalone'), then open Action Inbox and follow a delivery deep link to linked task ptk_seed_010!
    await page.getByTestId('work-project-item-prj_paginated').click();
    await page.getByTestId('work-project-header').getByText('Paginated Formal Suite', { exact: true }).waitFor();
    await page.getByTestId('work-task-filter-standalone').click();
    assert.equal(await page.getByTestId('work-task-filter-standalone').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getByTestId('work-task-item-ptk_seed_010').count(), 0, 'linked task ptk_seed_010 should be hidden under standalone filter');

    // Follow real Action Inbox -> Project Work delivery deep link
    await page.getByTestId('work-nav-inbox').click();
    await page.getByTestId('inbox-open-delivery-dlv_inbox_010').waitFor({ state: 'visible' });
    await page.getByTestId('inbox-open-delivery-dlv_inbox_010').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    {
      const deepUrl = new URL(page.url());
      assert.equal(deepUrl.pathname, '/work/projects/prj_paginated');
      assert.equal(deepUrl.searchParams.get('task'), 'ptk_seed_010');
      assert.equal(deepUrl.searchParams.get('delivery'), 'dlv_inbox_010');
    }
    const focusedTaskCard = page.getByTestId('work-task-item-ptk_seed_010');
    await focusedTaskCard.waitFor({ state: 'visible' });
    assert.equal(await focusedTaskCard.getAttribute('data-focused-task'), 'true');
    assert.equal(await page.getByTestId('work-task-filter-all').getAttribute('aria-pressed'), 'true', 'deep link must reset taskFilter to all');
    await focusedTaskCard.getByTestId('work-focused-delivery-pill').getByText('Delivery: dlv_inbox_010', { exact: true }).waitFor();

    // Deep-linked ?task=&delivery= also auto-opens TaskExecutionInspector highlighting dlv_inbox_010
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    const highlightedDeliveryCard = page.getByTestId('work-delivery-item-dlv_inbox_010');
    await highlightedDeliveryCard.waitFor({ state: 'visible' });
    assert.equal(await highlightedDeliveryCard.getAttribute('data-highlighted-delivery'), 'true');
    await highlightedDeliveryCard.getByTestId('work-highlighted-delivery-badge').waitFor({ state: 'visible' });

    // Verify smooth scroll brought the deep-linked task into the visible scroll viewport
    await waitUntil(async () => {
      return page.evaluate(() => {
        const scroller = document.querySelector('[data-testid="work-main-scroll"]');
        const card = document.querySelector('[data-testid="work-task-item-ptk_seed_010"]');
        if (!scroller || !card) return false;
        const sr = scroller.getBoundingClientRect();
        const cr = card.getBoundingClientRect();
        return scroller.scrollTop > 0 && cr.bottom > sr.top && cr.top < sr.bottom;
      });
    }, 'deep-linked task card must scroll into the visible viewport');

    await auditStrictHonesty(page);
    await auditDesktopLayout(page, 'desktop 1440x900 deep link', {
      expectSidebarVisible: true,
      expectInspectorVisible: true,
      minMainWidth: 680,
    });
    await saveShot(page, 'fixture-desktop-1440-task-deeplink.png');

    // Compact desktop 1024x768 on deep-linked task view: sidebar auto-yields, inspector & focused task stay visible
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitUntil(async () => {
      return page.evaluate(() => window.getComputedStyle(document.querySelector('#work-projects-drawer')).display === 'none');
    }, 'compact desktop 1024x768 deep link should auto-collapse sidebar when task inspector is open');
    await auditDesktopLayout(page, 'desktop 1024x768 deep link', {
      expectSidebarVisible: false,
      expectInspectorVisible: true,
      minMainWidth: 500,
    });
    await focusedTaskCard.waitFor({ state: 'visible' });
    assert.equal(await focusedTaskCard.getAttribute('data-focused-task'), 'true');
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    await saveShot(page, 'fixture-desktop-1024-task-deeplink.png');
    await page.setViewportSize({ width: 1440, height: 900 });

    // Hard reload preserves ?task=&delivery= query, focused task highlight, and TaskExecutionInspector delivery highlight
    await page.reload({ waitUntil: 'domcontentloaded' });
    await focusedTaskCard.waitFor({ state: 'visible' });
    assert.equal(await focusedTaskCard.getAttribute('data-focused-task'), 'true');
    await focusedTaskCard.getByTestId('work-focused-delivery-pill').getByText('Delivery: dlv_inbox_010', { exact: true }).waitFor();
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    await highlightedDeliveryCard.waitFor({ state: 'visible' });
    assert.equal(await highlightedDeliveryCard.getAttribute('data-highlighted-delivery'), 'true');

    // Dismiss clears query string, removes focused highlight, and closes TaskExecutionInspector cleanly
    await focusedTaskCard.getByTestId('work-focused-task-dismiss').click();
    await waitUntil(async () => new URL(page.url()).search === '', 'dismiss must clear ?task=&delivery= query string');
    assert.equal(await focusedTaskCard.getAttribute('data-focused-task'), null);
    await waitUntil(
      async () => (await page.getByTestId('work-task-inspector').count()) === 0,
      'dismiss must close TaskExecutionInspector cleanly',
    );

    // Unloaded page-2 deep link: ptk_seed_003 is on page 2 -> banner shows Load more tasks -> loading reveals & highlights it!
    await page.goto(`${baseURL}/work/projects/prj_paginated?task=ptk_seed_003&delivery=dlv_page2_9`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-task-deeplink-banner').waitFor({ state: 'visible' });
    await page.getByTestId('work-deeplink-banner-task').getByText('Task: ptk_seed_003', { exact: true }).waitFor();
    await page.getByTestId('work-deeplink-banner-delivery').getByText('Delivery: dlv_page2_9', { exact: true }).waitFor();
    await page.getByTestId('work-deeplink-load-more-btn').click();
    const page2TaskCard = page.getByTestId('work-task-item-ptk_seed_003');
    await page2TaskCard.waitFor({ state: 'visible' });
    assert.equal(await page2TaskCard.getAttribute('data-focused-task'), 'true');
    await page2TaskCard.getByTestId('work-focused-delivery-pill').getByText('Delivery: dlv_page2_9', { exact: true }).waitFor();
    assert.equal(await page.getByTestId('work-task-deeplink-banner').count(), 0, 'banner must hide once target task loads');
    await waitUntil(async () => {
      return page.evaluate(() => {
        const scroller = document.querySelector('[data-testid="work-main-scroll"]');
        const card = document.querySelector('[data-testid="work-task-item-ptk_seed_003"]');
        if (!scroller || !card) return false;
        const sr = scroller.getBoundingClientRect();
        const cr = card.getBoundingClientRect();
        return cr.bottom > sr.top && cr.top < sr.bottom;
      });
    }, 'page-2 deep-linked task card must scroll into view after loading more tasks');

    // Missing task on fully loaded small project -> honest banner without Load more + Dismiss clears URL
    await page.goto(`${baseURL}/work/projects/${activeProjectId}?task=ptk_nonexistent&delivery=dlv_missing`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-task-deeplink-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-deeplink-load-more-btn').count(), 0, 'no Load more button when all tasks are already loaded');
    await page.getByTestId('work-deeplink-dismiss-btn').click();
    await waitUntil(async () => new URL(page.url()).search === '', 'banner dismiss must clear deep-link query');
    assert.equal(await page.getByTestId('work-task-deeplink-banner').count(), 0);
    console.log('[pass] 8b. Delivery -> Project Task deep link (1440/1024, stale filter reset, scroll, reload, page-2 banner & dismiss)');

    await context.close();

    // --- MOBILE / ANDROID WEBVIEW CONTEXT ---
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const mPage = await mobileContext.newPage();
    activePage = mPage;
    mPage.setDefaultTimeout(20000);
    attachObservers(mPage);

    await mPage.addInitScript(() => {
      localStorage.setItem('codexBridge.language', 'en');
      localStorage.setItem('codexBridge.theme', 'light');
    });
    await mPage.route('**/api/**', (route) => fixture.handleRoute(route));
    await mPage.routeWebSocket('**/ws/**', (ws) => ws.onMessage(() => {}));

    // Load prj_paginated on 390x844 phone portrait
    await mPage.goto(`${baseURL}/work/projects/prj_paginated`, { waitUntil: 'domcontentloaded' });
    await mPage.getByTestId('work-project-header').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(mPage, 'phone 390x844 main');
    const desktopOnlyVisibleOnPhone = await mPage.evaluate(() => {
      return Array.from(document.querySelectorAll('.work-top-header .phone-desktop-only'))
        .filter((el) => {
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return style.display !== 'none' && rect.width > 0 && rect.height > 0;
        })
        .map((el) => (el.textContent || el.getAttribute('aria-label') || el.tagName).trim());
    });
    assert.deepEqual(
      desktopOnlyVisibleOnPhone,
      [],
      `phone-desktop-only elements in top header must stay hidden on phone viewports: ${JSON.stringify(desktopOnlyVisibleOnPhone)}`,
    );
    measurements.phone390x844Main = await auditMobileTouchAndInputs(mPage, 'phone 390x844 main');
    await auditStrictHonesty(mPage);
    await saveShot(mPage, 'fixture-phone-390x844-main.png');

    // Open Projects drawer -> single-layer role="dialog", touch targets >= 48px, input >= 16px, Escape closes
    await mPage.getByTestId('work-mobile-menu-btn').click();
    const drawerDialog = mPage.locator('#work-projects-drawer[role="dialog"]');
    await drawerDialog.waitFor({ state: 'visible' });
    assert.equal(await countVisibleDialogs(mPage), 1, 'Projects drawer must open as single-layer dialog');
    await assertNoHorizontalOverflow(mPage, 'phone 390x844 drawer');
    measurements.phone390x844Drawer = await auditMobileTouchAndInputs(mPage, 'phone 390x844 drawer');
    await mPage.keyboard.press('Escape');
    await waitUntil(async () => (await countVisibleDialogs(mPage)) === 0, 'Escape must close Projects drawer');

    // Open Requirement Inspector -> single-layer role="dialog", touch targets >= 48px, inputs >= 16px, Escape closes
    await mPage.getByTestId('work-requirement-item-req_deep').click();
    const inspectorDialog = mPage.locator('#work-requirement-inspector-surface[role="dialog"]');
    await inspectorDialog.waitFor({ state: 'visible' });
    await mPage.getByTestId('work-revision-form').waitFor({ state: 'visible' });
    assert.equal(await countVisibleDialogs(mPage), 1, 'Requirement inspector must open as single-layer dialog');
    await assertNoHorizontalOverflow(mPage, 'phone 390x844 inspector');
    measurements.phone390x844Inspector = await auditMobileTouchAndInputs(mPage, 'phone 390x844 inspector');
    await saveShot(mPage, 'fixture-phone-390x844-inspector.png');
    await mPage.keyboard.press('Escape');
    await waitUntil(async () => (await countVisibleDialogs(mPage)) === 0, 'Escape must close Requirement inspector');

    // 390x400 phone IME compressed: main readable area >= 120 CSS px, zero horizontal overflow
    await mPage.setViewportSize({ width: 390, height: 400 });
    await assertNoHorizontalOverflow(mPage, 'phone 390x400 IME');
    const imeHeight = await mPage.getByTestId('work-main-scroll').evaluate((el) => Math.round(el.getBoundingClientRect().height));
    assert.ok(imeHeight >= 120, `390x400 IME main readable area must be >= 120px, got ${imeHeight}`);
    measurements.phone390x400MainHeight = imeHeight;

    // 844x390 phone landscape: main readable area >= 120 CSS px, zero horizontal overflow
    await mPage.setViewportSize({ width: 844, height: 390 });
    await assertNoHorizontalOverflow(mPage, 'phone 844x390 landscape');
    const landscapeHeight = await mPage.getByTestId('work-main-scroll').evaluate((el) => Math.round(el.getBoundingClientRect().height));
    assert.ok(landscapeHeight >= 120, `844x390 landscape main readable area must be >= 120px, got ${landscapeHeight}`);
    measurements.phone844x390MainHeight = landscapeHeight;
    await saveShot(mPage, 'fixture-phone-844x390-landscape.png');
    console.log('[pass] 9. Mobile/Android WebView audit (390x844, 390x400, 844x390)');

    await mobileContext.close();

    assert.deepEqual(pageErrors, [], `pageerror detected: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(unexpectedConsoleErrors, [], `unexpected console errors detected: ${JSON.stringify(unexpectedConsoleErrors)}`);
    console.log('PROJECT WORK BROWSER FIXTURE SUITE PASSED:', JSON.stringify(measurements));
  } catch (err) {
    if (activePage && !activePage.isClosed()) {
      const bodyText = await activePage.locator('body').innerText().catch(() => '');
      console.error('Fixture check failure diagnostics:', {
        url: activePage.url(),
        pageErrors,
        unexpectedConsoleErrors,
        bodyText: bodyText.slice(0, 4000),
      });
    }
    throw err;
  } finally {
    await browser.close();
    if (frontendServer) await frontendServer.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

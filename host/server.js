#!/usr/bin/env node
/*
 * Secure Exam Portal - Teacher Host
 * Zero-dependency Node server. The teacher's own laptop is the host.
 * Serves the portal page (../index.html) and a small JSON API.
 * All data lives OUTSIDE this code folder, in ~/SecureExamData by default,
 * so updating the code (git pull or a fresh clone) never touches the data.
 * Set EXAM_DATA_DIR to use a different folder. Nothing leaves this machine
 * except through the link the teacher chooses to share.
 *
 * Run:  node server.js
 * Env:  PORT (default 8080), TEACHER_PIN (default 1234),
 *       EXAM_DATA_DIR (default ~/SecureExamData)
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { URL } = require('url');

const PORT = parseInt(process.env.PORT || '8080', 10);
const TEACHER_PIN = String(process.env.TEACHER_PIN || '1234');
const VERSION = 1;
const BODY_LIMIT = 80 * 1024 * 1024; // 80 MB

const HOST_DIR = __dirname;
const DATA_DIR = process.env.EXAM_DATA_DIR
  ? path.resolve(process.env.EXAM_DATA_DIR)
  : path.join(os.homedir(), 'SecureExamData');
const LEGACY_DATA_DIR = path.join(HOST_DIR, 'data');
const CLASSROOMS_FILE = path.join(DATA_DIR, 'classrooms.json');
const ASSESSMENTS_DIR = path.join(DATA_DIR, 'assessments');
const FILES_DIR = path.join(DATA_DIR, 'files');
const ATTEMPTS_DIR = path.join(DATA_DIR, 'attempts');
const PAGE_FILE = path.join(HOST_DIR, '..', 'index.html');

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile() && !fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}

// One-time move: if an old version kept data in host/data inside the code
// folder and the new data folder is still empty, copy it over (never
// overwrite, never delete the old copy).
function migrateLegacyData() {
  try {
    if (path.resolve(LEGACY_DATA_DIR) === path.resolve(DATA_DIR)) return;
    const legacyClassrooms = path.join(LEGACY_DATA_DIR, 'classrooms.json');
    if (!fs.existsSync(legacyClassrooms)) return;
    const newClassrooms = path.join(DATA_DIR, 'classrooms.json');
    let newIsEmpty = true;
    if (fs.existsSync(newClassrooms)) {
      try { newIsEmpty = JSON.parse(fs.readFileSync(newClassrooms, 'utf8')).length === 0; } catch (e) { newIsEmpty = true; }
    }
    if (!newIsEmpty) return;
    copyDirRecursive(LEGACY_DATA_DIR, DATA_DIR);
    console.log('Copied existing data from the old in-code folder to ' + DATA_DIR);
  } catch (e) {
    console.log('Data migration skipped: ' + e.message);
  }
}

function ensureDirs() {
  for (const d of [DATA_DIR, ASSESSMENTS_DIR, FILES_DIR, ATTEMPTS_DIR]) {
    fs.mkdirSync(d, { recursive: true });
  }
  migrateLegacyData();
  if (!fs.existsSync(CLASSROOMS_FILE)) {
    writeJsonAtomic(CLASSROOMS_FILE, []);
  }
}

function writeFileAtomic(file, data) {
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function writeJsonAtomic(file, obj) {
  writeFileAtomic(file, JSON.stringify(obj, null, 2));
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

// Keep only a plain file name: no folders, no "..", no slashes.
function sanitizeName(name) {
  if (typeof name !== 'string') return null;
  const base = path.basename(name.trim());
  if (!base || base === '.' || base === '..') return null;
  if (base.includes('/') || base.includes('\\') || base.includes('\0')) return null;
  return base;
}

// Resolve a file inside a folder and prove it stays inside.
function safeJoin(dir, name) {
  const clean = sanitizeName(name);
  if (!clean) return null;
  const resolvedDir = path.resolve(dir);
  const resolved = path.resolve(resolvedDir, clean);
  if (!resolved.startsWith(resolvedDir + path.sep)) return null;
  return resolved;
}

const MIME = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
};

function mimeFor(name) {
  return MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
}

// Decode a base64 data URL ("data:...;base64,XXXX") or plain base64 string.
function decodeDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const comma = dataUrl.indexOf(',');
  const b64 = dataUrl.startsWith('data:') && comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  try {
    return Buffer.from(b64, 'base64');
  } catch (e) {
    return null;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > BODY_LIMIT) {
        reject(Object.assign(new Error('Request is too large. The limit is 80 MB.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (e) {
    throw Object.assign(new Error('The request body is not valid JSON.'), { status: 400 });
  }
}

function checkPin(req, res) {
  const pin = req.headers['x-teacher-pin'];
  if (pin === undefined || String(pin) !== TEACHER_PIN) {
    sendError(res, 401, 'Teacher PIN is missing or wrong.');
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Storage: classrooms, assessments, attempts (in-memory index + disk)
// ---------------------------------------------------------------------------

let classrooms = []; // [{code, name}]
let attempts = new Map(); // attemptId -> record object

function loadState() {
  ensureDirs();
  classrooms = readJson(CLASSROOMS_FILE, []);
  if (!Array.isArray(classrooms)) classrooms = [];
  attempts = new Map();
  for (const entry of fs.readdirSync(ATTEMPTS_DIR)) {
    const dir = path.join(ATTEMPTS_DIR, entry);
    const file = path.join(dir, '..', entry + '.json');
    // attempts are stored as attempts/<id>.json files (snaps/files in subfolders named <id>/)
    if (entry.endsWith('.json') && fs.statSync(path.join(ATTEMPTS_DIR, entry)).isFile()) {
      const rec = readJson(path.join(ATTEMPTS_DIR, entry), null);
      if (rec && rec.attemptId) attempts.set(rec.attemptId, rec);
    }
    void dir; void file;
  }
}

function saveClassrooms() {
  writeJsonAtomic(CLASSROOMS_FILE, classrooms);
}

function assessmentPath(code) {
  return path.join(ASSESSMENTS_DIR, String(code).toUpperCase() + '.json');
}

function loadAssessment(code) {
  if (!code) return null;
  const f = assessmentPath(code);
  if (!fs.existsSync(f)) return null;
  return readJson(f, null);
}

function saveAttempt(rec) {
  attempts.set(rec.attemptId, rec);
  writeJsonAtomic(path.join(ATTEMPTS_DIR, rec.attemptId + '.json'), rec);
}

function newClassroomCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  for (let tries = 0; tries < 100; tries++) {
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[crypto.randomInt(chars.length)];
    if (!classrooms.some((c) => c.code === code)) return code;
  }
  throw new Error('Could not make a unique classroom code. Please try again.');
}

// ---------------------------------------------------------------------------
// Student-safe copy: remove answer keys before anything reaches a student.
// ---------------------------------------------------------------------------

const ANSWER_KEY_FIELDS = [
  'correct', 'correctIndex', 'correctOption', 'correctOptionIndex',
  'correctAnswer', 'correctAnswers', 'answerIndex', 'answerKey', 'answer',
];
const TESTCASE_SECRET_FIELDS = [
  'expected', 'expectedOutput', 'expectedStdout', 'expectedResult', 'output',
];

function studentSafeQuestion(q) {
  if (!q || typeof q !== 'object') return q;
  const copy = JSON.parse(JSON.stringify(q));
  for (const f of ANSWER_KEY_FIELDS) delete copy[f];
  if (Array.isArray(copy.testCases)) {
    copy.testCases = copy.testCases.map((tc) => {
      if (!tc || typeof tc !== 'object') return tc;
      const t = { ...tc };
      for (const f of TESTCASE_SECRET_FIELDS) delete t[f];
      return t;
    });
  }
  return copy;
}

function studentFileRef(code, stored) {
  if (!stored) return null;
  return {
    name: stored.name,
    size: stored.size,
    url: '/api/student/file?code=' + encodeURIComponent(code) +
         '&name=' + encodeURIComponent(stored.name),
  };
}

function studentSafeAssessment(a) {
  return {
    code: a.code,
    classroomCode: a.classroomCode || null,
    title: a.title,
    type: a.type,
    minutes: a.minutes,
    totalMarks: a.totalMarks,
    mode: a.mode,
    questions: Array.isArray(a.questions) ? a.questions.map(studentSafeQuestion) : [],
    materials: (Array.isArray(a.materials) ? a.materials : []).map((m) => studentFileRef(a.code, m)),
    paperFile: a.paperFile ? studentFileRef(a.code, a.paperFile) : null,
  };
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  // Health
  if (p === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, host: true, version: VERSION });
  }

  // Classrooms
  if (p === '/api/classrooms' && method === 'POST') {
    if (!checkPin(req, res)) return;
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return sendError(res, 400, 'Please give the classroom a name.');
    const code = newClassroomCode();
    classrooms.push({ code, name });
    saveClassrooms();
    return sendJson(res, 200, { code, name });
  }

  if (p === '/api/classrooms' && method === 'GET') {
    if (!checkPin(req, res)) return;
    const list = classrooms.map((c) => {
      const codes = [];
      if (fs.existsSync(ASSESSMENTS_DIR)) {
        for (const f of fs.readdirSync(ASSESSMENTS_DIR)) {
          if (!f.endsWith('.json')) continue;
          const a = readJson(path.join(ASSESSMENTS_DIR, f), null);
          if (a && a.classroomCode === c.code) codes.push(a.code);
        }
      }
      return { code: c.code, name: c.name, assessmentCodes: codes };
    });
    return sendJson(res, 200, list);
  }

  // Publish an assessment
  if (p === '/api/assessments' && method === 'POST') {
    if (!checkPin(req, res)) return;
    const body = await readJsonBody(req);
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!code) return sendError(res, 400, 'The assessment needs a code.');
    if (!/^[A-Z0-9_-]+$/.test(code)) {
      return sendError(res, 400, 'The assessment code may only use letters, numbers, - and _.');
    }

    const codeDir = path.join(FILES_DIR, code);
    fs.mkdirSync(codeDir, { recursive: true });

    const extractFile = (item) => {
      if (!item || typeof item !== 'object') return null;
      const name = sanitizeName(item.name || '');
      if (!name) return null;
      const buf = decodeDataUrl(item.dataUrl);
      if (!buf) return null;
      writeFileAtomic(path.join(codeDir, name), buf);
      return { name, size: buf.length };
    };

    const materials = [];
    if (Array.isArray(body.materials)) {
      for (const m of body.materials) {
        const stored = extractFile(m);
        if (stored) materials.push(stored);
      }
    }
    const paperFile = body.paperFile ? extractFile(body.paperFile) : null;

    const assessment = {
      code,
      classroomCode: body.classroomCode || null,
      title: body.title || '',
      type: body.type || 'Exam',
      minutes: body.minutes || null,
      totalMarks: body.totalMarks || null,
      mode: body.mode || 'built',
      questions: Array.isArray(body.questions) ? body.questions : [],
      materials,
      paperFile,
      publishedAt: new Date().toISOString(),
    };
    writeJsonAtomic(assessmentPath(code), assessment);
    return sendJson(res, 200, { ok: true, code });
  }

  // Student: fetch an assessment (answer keys removed)
  if (p === '/api/student/assessment' && method === 'GET') {
    const code = (url.searchParams.get('code') || '').toUpperCase();
    const a = loadAssessment(code);
    if (!a) return sendError(res, 404, 'not found');
    return sendJson(res, 200, studentSafeAssessment(a));
  }

  // Student: fetch a material / paper file
  if (p === '/api/student/file' && method === 'GET') {
    const code = (url.searchParams.get('code') || '').toUpperCase();
    const name = url.searchParams.get('name') || '';
    if (!code || !/^[A-Z0-9_-]+$/.test(code)) return sendError(res, 400, 'Bad request.');
    const a = loadAssessment(code);
    if (!a) return sendError(res, 404, 'not found');
    const file = safeJoin(path.join(FILES_DIR, code), name);
    if (!file || !fs.existsSync(file)) return sendError(res, 404, 'not found');
    const data = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': mimeFor(file), 'Content-Length': data.length });
    return res.end(data);
  }

  // Attempts: start
  if (p === '/api/attempts' && method === 'POST') {
    const body = await readJsonBody(req);
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const roll = typeof body.roll === 'string' ? body.roll.trim() : String(body.roll ?? '').trim();
    if (!code || !name || !roll) {
      return sendError(res, 400, 'Please send the assessment code, the student name and the roll number.');
    }
    const a = loadAssessment(code);
    if (!a) return sendError(res, 404, 'not found');

    for (const rec of attempts.values()) {
      if (rec.code === code && rec.roll === roll) {
        if (rec.status === 'active') {
          return sendError(res, 409, 'already active');
        }
        return sendError(res, 403, 'already submitted');
      }
    }

    const rec = {
      attemptId: crypto.randomBytes(12).toString('hex'),
      token: crypto.randomBytes(24).toString('hex'),
      code,
      name,
      roll,
      status: 'active',
      startedAt: new Date().toISOString(),
      submittedAt: null,
      answers: null,
      blocks: null,
      log: null,
      snaps: [],
      files: [],
    };
    saveAttempt(rec);
    return sendJson(res, 200, { attemptId: rec.attemptId, token: rec.token });
  }

  // Attempts: save / submit
  const attemptMatch = p.match(/^\/api\/attempts\/([a-f0-9]+)\/(save|submit)$/);
  if (attemptMatch && method === 'POST') {
    const id = attemptMatch[1];
    const action = attemptMatch[2];
    const rec = attempts.get(id);
    if (!rec) return sendError(res, 404, 'not found');
    const body = await readJsonBody(req);
    if (!body.token || body.token !== rec.token) {
      return sendError(res, 403, 'This attempt token is wrong.');
    }
    if (rec.status !== 'active') {
      return sendError(res, 403, 'already submitted');
    }

    if (action === 'save') {
      if ('answers' in body) rec.answers = body.answers;
      if ('blocks' in body) rec.blocks = body.blocks;
      if ('log' in body) rec.log = body.log;
      rec.lastSavedAt = new Date().toISOString();
      saveAttempt(rec);
      return sendJson(res, 200, { ok: true });
    }

    // submit
    const status = body.status === 'quit' ? 'quit' : 'finished';
    if ('answers' in body) rec.answers = body.answers;
    if ('blocks' in body) rec.blocks = body.blocks;
    if ('log' in body) rec.log = body.log;

    const attemptDir = path.join(ATTEMPTS_DIR, rec.attemptId);
    const snapsDir = path.join(attemptDir, 'snaps');
    const filesDir = path.join(attemptDir, 'files');
    fs.mkdirSync(snapsDir, { recursive: true });
    fs.mkdirSync(filesDir, { recursive: true });

    rec.snaps = [];
    if (Array.isArray(body.snaps)) {
      body.snaps.forEach((snap, i) => {
        if (!snap || typeof snap !== 'object') return;
        const buf = decodeDataUrl(snap.dataUrl);
        if (!buf) return;
        const kind = sanitizeName(String(snap.kind || 'snap').replace(/[^a-zA-Z0-9_-]+/g, '-')) || 'snap';
        const fileName = String(i + 1).padStart(3, '0') + '-' + kind + '.jpg';
        writeFileAtomic(path.join(snapsDir, fileName), buf);
        rec.snaps.push({ kind: snap.kind || 'snap', at: snap.at || null, file: fileName, size: buf.length });
      });
    }

    rec.files = [];
    if (Array.isArray(body.files)) {
      for (const f of body.files) {
        if (!f || typeof f !== 'object') continue;
        const name = sanitizeName(f.name || '');
        if (!name) continue;
        const buf = decodeDataUrl(f.dataUrl);
        if (!buf) continue;
        writeFileAtomic(path.join(filesDir, name), buf);
        rec.files.push({ name, size: buf.length });
      }
    }

    rec.status = status;
    rec.submittedAt = new Date().toISOString();
    saveAttempt(rec);
    return sendJson(res, 200, { ok: true });
  }

  // Teacher: attempts list for one assessment code
  if (p === '/api/teacher/attempts' && method === 'GET') {
    if (!checkPin(req, res)) return;
    const code = (url.searchParams.get('code') || '').toUpperCase();
    const list = [];
    for (const rec of attempts.values()) {
      if (code && rec.code !== code) continue;
      list.push({
        id: rec.attemptId,
        name: rec.name,
        roll: rec.roll,
        status: rec.status,
        startedAt: rec.startedAt,
        submittedAt: rec.submittedAt,
      });
    }
    list.sort((x, y) => String(x.startedAt).localeCompare(String(y.startedAt)));
    return sendJson(res, 200, list);
  }

  // Teacher: one full attempt record
  const teacherAttemptMatch = p.match(/^\/api\/teacher\/attempts\/([a-f0-9]+)$/);
  if (teacherAttemptMatch && method === 'GET') {
    if (!checkPin(req, res)) return;
    const rec = attempts.get(teacherAttemptMatch[1]);
    if (!rec) return sendError(res, 404, 'not found');
    const full = JSON.parse(JSON.stringify(rec));
    delete full.token;
    full.snaps = (rec.snaps || []).map((s) => ({
      kind: s.kind,
      at: s.at,
      url: '/api/teacher/file?attempt=' + encodeURIComponent(rec.attemptId) +
           '&name=' + encodeURIComponent(s.file),
    }));
    full.files = (rec.files || []).map((f) => ({
      name: f.name,
      url: '/api/teacher/file?attempt=' + encodeURIComponent(rec.attemptId) +
           '&name=' + encodeURIComponent(f.name),
    }));
    return sendJson(res, 200, full);
  }

  // Teacher: download one snap or answer file of an attempt
  if (p === '/api/teacher/file' && method === 'GET') {
    if (!checkPin(req, res)) return;
    const attemptId = url.searchParams.get('attempt') || '';
    const name = url.searchParams.get('name') || '';
    const rec = attempts.get(attemptId);
    if (!rec) return sendError(res, 404, 'not found');
    const attemptDir = path.join(ATTEMPTS_DIR, rec.attemptId);
    for (const sub of ['snaps', 'files']) {
      const file = safeJoin(path.join(attemptDir, sub), name);
      if (file && fs.existsSync(file)) {
        const data = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': mimeFor(file), 'Content-Length': data.length });
        return res.end(data);
      }
    }
    return sendError(res, 404, 'not found');
  }

  return sendError(res, 404, 'not found');
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

function lanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (e) {
    return sendError(res, 400, 'Bad request.');
  }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }

    // Every other path serves the one portal page (single link for everyone).
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!fs.existsSync(PAGE_FILE)) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(
          'The portal page (index.html) was not found.\n' +
          'Please place the host folder next to index.html, inside the secure-exam-portal folder, then start again.\n'
        );
      }
      const data = fs.readFileSync(PAGE_FILE);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': data.length });
      return res.end(req.method === 'HEAD' ? undefined : data);
    }

    return sendError(res, 404, 'not found');
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    if (status >= 500) console.error('Server error:', err);
    if (!res.headersSent) {
      sendError(res, status, status >= 500 ? 'Something went wrong on the host. Please try again.' : err.message);
    } else {
      res.end();
    }
  }
});

loadState();

server.listen(PORT, '0.0.0.0', () => {
  const ip = lanIp();
  console.log('');
  console.log('  Secure Exam Portal - Teacher Host is running.');
  console.log('');
  console.log('  Teacher link (on this laptop):  http://localhost:' + PORT);
  console.log('  Student link (on this laptop):  http://localhost:' + PORT);
  if (ip) {
    console.log('  Student link (same Wi-Fi):      http://' + ip + ':' + PORT);
  }
  console.log('');
  console.log('  Teacher PIN: ' + (process.env.TEACHER_PIN ? '(the TEACHER_PIN you set)' : '1234 (default)'));
  console.log('  Data folder: ' + DATA_DIR);
  console.log('  Keep this laptop on and awake during the exam.');
  console.log('  Press Ctrl+C to stop.');
  console.log('');
});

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

const PORT = parseInt(process.env.PORT || process.env.TEACHER_PORT || '8080', 10);
const STUDENT_PORT = parseInt(process.env.STUDENT_PORT || '8081', 10);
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
const STUDENT_PAGE_FILE = path.join(HOST_DIR, '..', 'student.html');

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
    timingMode: a.timingMode || 'duration',
    deadline: a.deadline || null,
    hasRoster: Array.isArray(a.roster) && a.roster.length > 0,
    totalMarks: a.totalMarks,
    mode: a.mode,
    questions: Array.isArray(a.questions) ? a.questions.map(studentSafeQuestion) : [],
    materials: (Array.isArray(a.materials) ? a.materials : []).map((m) => studentFileRef(a.code, m)),
    paperFile: a.paperFile ? studentFileRef(a.code, a.paperFile) : null,
  };
}

// ---------------------------------------------------------------------------
// Minimal ZIP writer (STORE method, no compression, no dependencies)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // STORE
    local.writeUInt32LE(0, 10); // time/date unused
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, e.data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt32LE(0, 12);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(e.data.length, 20);
    cen.writeUInt32LE(e.data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + e.data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------

async function handleApi(req, res, url, studentOnly) {
  const p = url.pathname;
  const method = req.method;

  // On the student port, teacher routes do not exist at all.
  if (studentOnly) {
    const isStudentRoute =
      p === '/api/health' ||
      p.startsWith('/api/student/') ||
      p === '/api/attempts' ||
      /^\/api\/attempts\/[a-f0-9]+\/(save|submit|start)$/.test(p);
    if (!isStudentRoute) return sendError(res, 404, 'not found');
  }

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
      timingMode: body.timingMode === 'deadline' ? 'deadline' : 'duration',
      deadline: typeof body.deadline === 'string' && body.deadline ? body.deadline : null,
      roster: Array.isArray(body.roster)
        ? [...new Set(body.roster.map((r) => String(r).trim().toUpperCase()).filter(Boolean))]
        : [],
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
    if (!a) return sendError(res, 404, 'This exam code was not found on the host. Ask your teacher to publish the assessment to a classroom, then try again.');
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
    if (!a) return sendError(res, 404, 'This exam code was not found on the host. Ask your teacher to publish the assessment to a classroom, then try again.');

    if (Array.isArray(a.roster) && a.roster.length > 0) {
      const rollNorm = roll.trim().toUpperCase();
      if (!a.roster.includes(rollNorm)) {
        return sendError(res, 403, 'Your roll number is not on the list for this exam. Check your roll number, or ask your teacher.');
      }
    }
    if (a.timingMode === 'deadline' && a.deadline) {
      if (Date.now() > new Date(a.deadline).getTime()) {
        return sendError(res, 403, "This exam's deadline has passed.");
      }
    }

    for (const rec of attempts.values()) {
      if (rec.code === code && rec.roll === roll) {
        if (rec.status === 'joined') {
          // Joined but the exam never started (still at the camera /
          // screen-share checks). A refresh or a new tab here must NOT
          // lock the student out: hand back the same attempt. The lock
          // only applies once the exam has actually started.
          return sendJson(res, 200, {
            attemptId: rec.attemptId,
            token: rec.token,
            status: 'joined',
            rejoined: true,
          });
        }
        if (rec.status === 'active') {
          if (rec.resumeAllowed) {
            // Teacher approved a resume (dead laptop, crash, new device):
            // same attempt, fresh token, saved work handed back.
            rec.resumeAllowed = false;
            rec.token = crypto.randomBytes(32).toString('hex');
            rec.resumedAt = new Date().toISOString();
            saveAttempt(rec);
            return sendJson(res, 200, {
              attemptId: rec.attemptId,
              token: rec.token,
              resumed: true,
              startedAt: rec.startedAt,
              extraMinutes: rec.extraMinutes || 0,
              answers: rec.answers,
              blocks: rec.blocks,
              log: rec.log,
            });
          }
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
      status: 'joined',
      extraMinutes: 0,
      startedAt: null,
      submittedAt: null,
      answers: null,
      blocks: null,
      log: null,
      snaps: [],
      files: [],
    };
    saveAttempt(rec);
    return sendJson(res, 200, { attemptId: rec.attemptId, token: rec.token, status: 'joined' });
  }

  // Attempts: start the exam (the lock applies from this moment, not join)
  const startMatch = p.match(/^\/api\/attempts\/([a-f0-9]+)\/start$/);
  if (startMatch && method === 'POST') {
    const rec = attempts.get(startMatch[1]);
    if (!rec) return sendError(res, 404, 'not found');
    const body = await readJsonBody(req);
    if (!body.token || body.token !== rec.token) {
      return sendError(res, 403, 'This attempt token is wrong.');
    }
    if (rec.status === 'finished' || rec.status === 'quit') {
      return sendError(res, 403, 'already submitted');
    }
    if (rec.status === 'joined') {
      const a = loadAssessment(rec.code);
      if (a && a.timingMode === 'deadline' && a.deadline) {
        const dl = new Date(a.deadline).getTime() + (rec.extraMinutes || 0) * 60000;
        if (Date.now() > dl) return sendError(res, 403, "This exam's deadline has passed.");
      }
      rec.status = 'active';
      rec.startedAt = new Date().toISOString();
      saveAttempt(rec);
    }
    // Already active: idempotent, returns the original start time.
    return sendJson(res, 200, {
      ok: true,
      status: rec.status,
      startedAt: rec.startedAt,
      extraMinutes: rec.extraMinutes || 0,
    });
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
    if (rec.status === 'finished' || rec.status === 'quit') {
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

  // Teacher: allow a student whose device died to resume the same attempt.
  // One approval allows one resume join; the join returns the saved work.
  if (p === '/api/teacher/attempts/allow-resume' && method === 'POST') {
    if (!checkPin(req, res)) return;
    const body = await readJsonBody(req);
    const rec = attempts.get(String(body.attemptId || ''));
    if (!rec) return sendError(res, 404, 'That attempt was not found on this host.');
    if (rec.status !== 'active') return sendError(res, 409, 'That attempt is already ' + rec.status + '.');
    rec.resumeAllowed = true;
    saveAttempt(rec);
    return sendJson(res, 200, { ok: true, attemptId: rec.attemptId, resumeAllowed: true });
  }

  // Teacher: give one student extra time
  if (p === '/api/teacher/attempts/extend' && method === 'POST') {
    if (!checkPin(req, res)) return;
    const body = await readJsonBody(req);
    const rec = attempts.get(String(body.attemptId || ''));
    if (!rec) return sendError(res, 404, 'not found');
    const mins = Math.max(0, Math.min(600, parseInt(body.minutes, 10) || 0));
    if (!mins) return sendError(res, 400, 'Please send minutes to add.');
    rec.extraMinutes = (rec.extraMinutes || 0) + mins;
    saveAttempt(rec);
    return sendJson(res, 200, { ok: true, extraMinutes: rec.extraMinutes });
  }

  // Student: poll own attempt state (extra time, status)
  if (p === '/api/student/attempt-state' && method === 'GET') {
    const rec = attempts.get(url.searchParams.get('attemptId') || '');
    if (!rec) return sendError(res, 404, 'not found');
    if ((url.searchParams.get('token') || '') !== rec.token) {
      return sendError(res, 403, 'This attempt token is wrong.');
    }
    return sendJson(res, 200, { status: rec.status, startedAt: rec.startedAt, extraMinutes: rec.extraMinutes || 0 });
  }

  // Teacher: download all submissions for one assessment as a zip
  if (p === '/api/teacher/export' && method === 'GET') {
    if (!checkPin(req, res)) return;
    const code = (url.searchParams.get('code') || '').toUpperCase();
    const a = loadAssessment(code);
    if (!a) return sendError(res, 404, 'not found');
    const entries = [];
    const safePart = (s) => String(s || '').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'student';
    for (const rec of attempts.values()) {
      if (rec.code !== code) continue;
      const folder = safePart(rec.roll) + '_' + safePart(rec.name) + '/';
      entries.push({ name: folder + 'answers.json', data: Buffer.from(JSON.stringify({
        name: rec.name, roll: rec.roll, status: rec.status,
        startedAt: rec.startedAt, submittedAt: rec.submittedAt,
        extraMinutes: rec.extraMinutes || 0,
        answers: rec.answers, blocks: rec.blocks,
      }, null, 2)) });
      if (Array.isArray(rec.blocks)) {
        rec.blocks.forEach((b, i) => {
          if (!b || typeof b !== 'object') return;
          const codeText = [b.code, b.text, b.content, b.value].find((v) => typeof v === 'string' && v.trim());
          if (!codeText) return;
          const lang = String(b.lang || b.language || b.type || '').toLowerCase();
          const ext = lang.includes('c++') || lang.includes('cpp') ? 'cpp'
            : lang.includes('python') || lang.includes('py') ? 'py' : 'txt';
          const label = safePart(b.label || b.questionLabel || b.forQuestion || ('block_' + (i + 1)));
          entries.push({ name: folder + label + '_code.' + ext, data: Buffer.from(codeText) });
        });
      }
      const logLines = Array.isArray(rec.log) ? rec.log.map((l) => typeof l === 'string' ? l : JSON.stringify(l)) : [];
      entries.push({ name: folder + 'log.txt', data: Buffer.from(logLines.join('\n')) });
      const attemptDir = path.join(ATTEMPTS_DIR, rec.attemptId);
      for (const sub of ['files', 'snaps']) {
        const dir = path.join(attemptDir, sub);
        if (!fs.existsSync(dir)) continue;
        for (const f of fs.readdirSync(dir)) {
          const fp = path.join(dir, f);
          if (fs.statSync(fp).isFile()) {
            entries.push({ name: folder + (sub === 'files' ? 'uploaded/' : 'evidence/') + f, data: fs.readFileSync(fp) });
          }
        }
      }
    }
    if (!entries.length) return sendError(res, 404, 'No submissions yet for this assessment.');
    const zip = buildZip(entries);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': zip.length,
      'Content-Disposition': 'attachment; filename="' + code + '_submissions.zip"',
    });
    return res.end(zip);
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

function makeHandler(pageFile, studentOnly) {
  return async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (e) {
      return sendError(res, 400, 'Bad request.');
    }

    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, studentOnly);
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        // Student page join shortcut: /join/CODE -> /?code=CODE
        if (studentOnly) {
          const joinMatch = url.pathname.match(/^\/join\/([A-Za-z0-9_-]+)$/);
          if (joinMatch) {
            res.writeHead(302, { Location: '/?code=' + encodeURIComponent(joinMatch[1].toUpperCase()) });
            return res.end();
          }
        }
        if (!fs.existsSync(pageFile)) {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end(
            'A portal page file was not found (' + path.basename(pageFile) + ').\n' +
            'Please keep index.html and student.html next to the host folder, inside the secure-exam-portal folder, then start again.\n'
          );
        }
        const data = fs.readFileSync(pageFile);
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
  };
}

loadState();

// Teacher app: this laptop ONLY (127.0.0.1). No tunnel, no network access.
const teacherServer = http.createServer(makeHandler(PAGE_FILE, false));
// Student page: reachable from the network / tunnel. Student APIs only.
const studentServer = http.createServer(makeHandler(STUDENT_PAGE_FILE, true));

teacherServer.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  Secure Exam Portal - Teacher Host is running.');
  console.log('');
  console.log('  TEACHER app (this laptop only):  http://localhost:' + PORT);
  console.log('  Teacher PIN: ' + (process.env.TEACHER_PIN ? '(the TEACHER_PIN you set)' : '1234 (default)'));
  console.log('  Data folder: ' + DATA_DIR);
});

studentServer.listen(STUDENT_PORT, '0.0.0.0', () => {
  const ip = lanIp();
  console.log('  STUDENT page (same laptop):      http://localhost:' + STUDENT_PORT);
  if (ip) {
    console.log('  STUDENT page (same Wi-Fi):       http://' + ip + ':' + STUDENT_PORT);
  }
  console.log('');
  console.log('  For students on the internet, run a tunnel on the STUDENT port:');
  console.log('    cloudflared tunnel --url http://localhost:' + STUDENT_PORT);
  console.log('  Share that tunnel link with students. The teacher app is never on it.');
  console.log('');
  console.log('  Keep this laptop on and awake during the exam.');
  console.log('  Press Ctrl+C to stop.');
  console.log('');
});

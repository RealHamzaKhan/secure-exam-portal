# Secure Exam Portal

An online exam portal where students take the whole paper in one locked,
fullscreen playground, and the teacher hosts everything on their own laptop.

- Students join with one link and a code. No accounts, no installs.
- Python and C++ run on the student's own machine (WebAssembly sandbox),
  like a Jupyter notebook: cells, pip installs, plots, files.
- Camera + entire-screen share + fullscreen are required before the exam
  can start. Leaving is logged and locks the exam until the student returns
  or types "I quit", which ends the attempt for good.
- Evidence is a rolling buffer: only snaps around a flagged moment are
  saved, at full quality, for the teacher to judge. Nothing auto-fails.

## Two ways to run it

### 1. Simple page (GitHub Pages)
Open https://realhamzakhan.github.io/secure-exam-portal/
Everything is stored in that browser only. Good for a quick test.
Demo exam code: DEMO01. Full test assessment code: FULLTEST.
Teacher PIN: 1234.

### 2. Teacher host (real classes)
Your laptop is the server. Papers, answers, files and snaps are saved on
your machine. Full instructions: [host/README-HOST.md](host/README-HOST.md)

Quick start:
1. Install Node.js LTS from https://nodejs.org
2. Keep the `host` folder next to `index.html` (as in this repo).
3. Mac/Linux: run `./start-mac-linux.sh` inside the `host` folder.
   Windows: double-click `start-windows.bat`.
4. Open http://localhost:8080, Teacher side, PIN 1234.
5. Create a classroom, build an assessment, Publish it.
6. Students open the link the host prints (same Wi-Fi) or a free
   Cloudflare tunnel link (internet), and join with the code.

## Files
- `index.html` - the whole portal page (teacher + student).
- `host/server.js` - the teacher host program (zero dependencies, Node).
- `host/README-HOST.md` - full host guide, data layout, troubleshooting.

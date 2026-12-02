# Secure Exam Portal

An online exam portal where students take the whole paper in one locked,
fullscreen playground, and the teacher hosts everything on their own laptop.

- Students join with one link and a code. No accounts, no installs.
- The student page is a separate file with no teacher code in it. The
  teacher app listens on the teacher's laptop only and can never be
  reached through the student link.
- Python and C++ run on the student's own machine (WebAssembly sandbox),
  like a Jupyter notebook: cells, pip installs, plots, files.
- Camera + entire-screen share + fullscreen are required before the exam
  can start. Leaving is logged and locks the exam until the student returns
  or types "I quit", which ends the attempt for good.
- Evidence is video episodes around flagged moments, for the teacher to
  judge. Nothing auto-fails.
- Failure-proof: if the host or a student's connection or laptop dies
  mid-exam, work is saved on the student's device, sent when things
  return, or handed over as one submission file. A teacher can allow a
  student to resume on a new machine with the saved work.

## Two ways to run it

### 1. Simple page (GitHub Pages)
Open https://realhamzakhan.github.io/secure-exam-portal/
Everything is stored in that browser only. Good for a quick test.
Demo exam code: DEMO01. Full test assessment code: FULLTEST.
Teacher PIN: 1234.

### 2. Teacher host (real classes)
Your laptop is the server. Papers, answers, files and evidence are saved
on your machine. Full instructions: [host/README-HOST.md](host/README-HOST.md)

Quick start:
1. Install Node.js LTS from https://nodejs.org
2. Keep the `host` folder next to `index.html` and `student.html`
   (as in this repo).
3. Mac/Linux: run `./start-mac-linux.sh` inside the `host` folder.
   Windows: double-click `start-windows.bat`.
4. Teacher app (this laptop only): http://localhost:8080, PIN 1234.
5. Create a classroom, build an assessment, Publish it.
6. Students use the student page on port 8081: the same-Wi-Fi link the
   host prints, or a free Cloudflare tunnel on port 8081. Paste the
   tunnel link into the Student link base box in Admin, then share the
   Copy student link for the assessment.

## Files
- `index.html` - the teacher app (also the standalone test page).
- `student.html` - the student-only exam page. No teacher code.
- `host/server.js` - the teacher host program (zero dependencies, Node).
  Serves the teacher app on 127.0.0.1:8080 and the student page on
  port 8081, with teacher APIs existing only on the teacher port.
- `host/README-HOST.md` - full host guide, data layout, troubleshooting.

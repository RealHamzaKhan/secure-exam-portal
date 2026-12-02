# Secure Exam Portal — Teacher Host

## What this is

Your own laptop is the host.

- The teacher side runs on your laptop.
- Students open **one single link** in their browser and join with a code.
- Every paper, every student answer, every file and every evidence snap is
  saved **on your machine**, in the `SecureExamData` folder in your home
  folder (outside the code, so updates never touch it).
- Nothing is sent to any outside server or free database.
- Student code (Python and C++) still runs on the **student's own machine**,
  in the browser sandbox. Your laptop only serves the page and receives the
  finished work. It does not run student code.

## What you need

1. A laptop (Mac, Windows or Linux).
2. **Node.js LTS** — free, from https://nodejs.org
   Install it once. After that, starting the host is one double-click or one
   command.

## Start the host

Keep the `host` folder where it is: inside the `secure-exam-portal` folder,
next to `index.html`. Do not move `server.js` out of the `host` folder.

### Mac

1. Open the `host` folder in Terminal (right-click the folder, or open
   Terminal and `cd` into it).
2. Run: `./start-mac-linux.sh`
3. Leave the Terminal window open during the exam.

### Windows

1. Open the `host` folder.
2. Double-click `start-windows.bat`.
3. Leave the black window open during the exam.

### Linux

1. Open a terminal in the `host` folder.
2. Run: `./start-mac-linux.sh`
3. Leave the terminal open during the exam.

When it starts, it prints the links, for example:

```
Teacher link (on this laptop):  http://localhost:8080
Student link (same Wi-Fi):      http://192.168.1.20:8080
```

## Teacher flow

1. Start the host (above).
2. On the same laptop, open the teacher link: `http://localhost:8080`
3. Open the **Teacher** side and enter the PIN.
   - Default PIN: **1234**
   - To change it, set the `TEACHER_PIN` environment variable before
     starting, for example on Mac/Linux:
     `TEACHER_PIN=9876 ./start-mac-linux.sh`
     On Windows: `set TEACHER_PIN=9876` then run `start-windows.bat`.
4. Create a **classroom**. The host gives it a unique 6-character code.
   Note the code.
5. Build your assessment (Exam, Quiz or Assignment): add questions, attach
   helping material files, or upload the paper itself.
6. **Publish** the assessment to the classroom. Students can now join it
   with its code.

## Student flow

Students need only two things: the link and the code.

### Students on the same Wi-Fi (for example, one lab or one classroom)

Share the **same Wi-Fi link** printed at startup, for example
`http://192.168.1.20:8080`, plus the assessment code.

### Students on the internet

Your laptop is not on the internet by itself. Use the free Cloudflare
tunnel:

1. Install `cloudflared` (free):
   https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
2. While the host is running, open a second terminal and run:

   ```
   cloudflared tunnel --url http://localhost:8080
   ```

3. It prints an `https://...` link. Share **that** link plus the code.
   The link changes every time you start the tunnel, so share the new one
   for each exam.

The student opens the link, enters name, roll number and the code, passes
the camera / screen-share / fullscreen checks, and takes the exam. When the
student finishes or quits, the attempt, the answers, the files and the
evidence snaps arrive on your laptop automatically.

## Student link, roster, deadline, extra time, export

- **Student link:** share the link ending in `/student` (the host prints
  it, and the teacher page has a "Copy student link" button). That link
  never shows the teacher side. Use the normal link only for yourself.
- **Teacher PIN:** the page checks the PIN against the host every time in
  host mode, and asks again on each fresh load. If you start the host
  with a new `TEACHER_PIN`, first stop the old host fully (Ctrl+C) or the
  old one keeps serving on the same port with the old PIN.
- **Roster:** in the assessment editor, "Who can join" takes roll numbers
  typed by hand or from any CSV file (the roll number column is found
  automatically). Only listed roll numbers can join that exam. Empty list
  means open to everyone.
- **Timing:** choose fixed minutes, or a deadline (date and time). With a
  deadline, the exam ends for everyone at that time, and late joiners get
  only the time left.
- **Extra time:** in the attempts view, "+10 min" / "+30 min" next to a
  student adds time to that student only, even during the exam.
- **Export:** "Download all submissions (.zip)" in the attempts view gives
  one folder per student: answers, code files, uploaded files, evidence
  and the log.

## Rules to remember

- **The laptop must stay on and awake for the whole exam.**
  If it sleeps, or you close the lid, the exam stops for everyone.
  Plug it into power and turn off sleep during the exam.
- Keep the host window (Terminal / black window) open. Closing it stops
  the host.
- One attempt per roll number: a student who finished or quit cannot join
  the same assessment again.

## Where your data lives

Your data lives OUTSIDE the code folder, in its own folder on your
computer: `SecureExamData` in your home folder (for example
`/Users/yourname/SecureExamData` on a Mac, `C:\Users\yourname\SecureExamData`
on Windows). The host prints the exact path when it starts.

This is on purpose: **updating the system never touches your data.**
When a new version comes out, just update the code (`git pull`, or clone
again into a new folder) and start the host. It reads the same
`SecureExamData` folder, so your classrooms, assessments, attempts and
evidence are all still there. To use a different data folder, set
`EXAM_DATA_DIR` before starting the host.

Inside the data folder:

| Folder / file | What is inside |
| --- | --- |
| `classrooms.json` | Your classrooms and their codes |
| `assessments/<CODE>.json` | One published assessment per file |
| `files/<CODE>/` | Material files and paper files of that assessment, with their real names |
| `attempts/<id>.json` | One student's attempt: answers, blocks, log, status |
| `attempts/<id>/snaps/` | Evidence clips saved around flagged moments |
| `attempts/<id>/files/` | Files that student uploaded as answers |

Old versions kept data in `host/data` inside the code folder. On first
start, the new host copies that data into `SecureExamData` automatically
(it never overwrites and never deletes the old copy).

**Backup:** copy the whole `SecureExamData` folder anywhere (USB, drive).
That is the full backup. Copy it back to restore.

## Privacy

Nothing leaves this machine except through the link you share.
There is no account, no cloud and no third-party database. If you use the
Cloudflare tunnel, students reach your laptop through that tunnel link only
while you keep it running.

## Troubleshooting

- **"Port is busy" / the host will not start:**
  Something else is using port 8080. Use another port:
  Mac/Linux: `PORT=8090 ./start-mac-linux.sh`
  Windows: `set PORT=8090` then run `start-windows.bat`.
  Then use `http://localhost:8090` as the link.
- **A student cannot open the link:**
  Check the student is on the same Wi-Fi as your laptop, or use the
  Cloudflare tunnel link for internet students. Also check your laptop did
  not go to sleep.
- **Node.js was not found:**
  Install Node.js LTS from https://nodejs.org and run the start file again.
- **Forgot the PIN:**
  The PIN is the `TEACHER_PIN` you set. If you never set one, it is `1234`.
  Stop the host, start it again with a new `TEACHER_PIN`, and use that.
- **The page says index.html was not found:**
  The `host` folder must sit inside the `secure-exam-portal` folder, next
  to `index.html`. Move it back and start again.

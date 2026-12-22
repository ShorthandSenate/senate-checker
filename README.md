# ศูนย์ฐานข้อมูลตรวจรายงานการประชุมวุฒิสภา (Google AI Studio Auto-Sync Hub)

ระบบดึงข้อมูลอัตโนมัติ (Zero-Link-Change Architecture) ที่แปลงแหล่งข้อมูลทางการทุกแห่งให้เป็น **ไฟล์ข้อความนิ่ง (Static Plain Text `.txt`)** ที่ไม่มี JavaScript เพื่อให้ **Google AI Studio (`URL Context`)** อ่านข้อมูลล่าสุดได้ครบถ้วนทุกครั้ง โดยไม่ต้องคอยอัปเดตมือ

---

## ๑. ไฟล์ข้อความนิ่งที่ระบบสร้างให้อัตโนมัติ (ใน `public/data/`)

| ไฟล์ | แหล่งข้อมูลต้นทาง | การอัปเดต |
| --- | --- | --- |
| `public/data/senators.txt` | เว็บไซต์วุฒิสภา (`senate.go.th`) ครบทุกหน้า | อัตโนมัติทุกวัน ๐๒:๐๐ น. |
| `public/data/kitwut_terms.txt` | เว็บคำทับศัพท์กิจวุฒิ (Google Apps Script) | อัตโนมัติทุกวัน ๐๒:๐๐ น. |
| `public/data/orst_verified.txt` | คลังคำทับศัพท์ที่เช็กจริงจาก ๓ เว็บราชบัณฑิตฯ | อัปเดตจากบัญชีหลัก + `config/watch_words.txt` |
| `public/data/rules_update.txt` | หลักเกณฑ์เพิ่มเติม (`config/rules_update.md` หรือลิงก์ Google Drive/Sheet) | อัตโนมัติเมื่อมีการแก้ไข |
| `public/data/manifest.json` | ข้อมูลสถานะการซิงก์และจำนวนรายการล่าสุด | อัตโนมัติทุกครั้งที่ซิงก์ |

> **Safety Guard:** หากวันใดเว็บไซต์ต้นทางล่มหรือดึงข้อมูลได้ต่ำกว่าเกณฑ์ขั้นต่ำ ระบบจะ **ไม่เขียนทับไฟล์เดิม** เพื่อไม่ให้ฐานข้อมูลใน Google AI Studio ว่างเปล่า

---

## ๒. วิธีเปิดใช้งานระบบอัตโนมัติบน GitHub Pages (ทำครั้งเดียวจบ)

1. **Push โค้ดขึ้น GitHub** (`ShorthandSenate/senate-checker`):
   ```bash
   git add .
   git commit -m "feat: add Google AI Studio auto-sync knowledge hub"
   git push origin main
   ```
2. **เปิดใช้งาน GitHub Pages:**
   - เข้าไปที่ Repository บน GitHub → **Settings** → **Pages**
   - ในหัวข้อ **Build and deployment → Source** เลือกเป็น **GitHub Actions**
3. **เปิดสิทธิ์ให้ GitHub Actions เขียนไฟล์อัปเดตได้:**
   - ไปที่ **Settings** → **Actions** → **General** → **Workflow permissions**
   - เลือก **Read and write permissions** แล้วกด **Save**
4. **ทดสอบรันครั้งแรกทันที:**
   - ไปที่แท็บ **Actions** → เลือก **Daily Sync Senate Proofreading Hub (AI Studio)** → กด **Run workflow**
   - รอประมาณ ๑–๒ นาที ระบบจะดึงข้อมูลล่าสุดทุกเว็บและเผยแพร่ขึ้น `https://shorthandsenate.github.io/senate-checker/`

---

## ๓. นำลิงก์ถาวร ๔ ลิงก์ไปวางใน Google AI Studio (ทำครั้งเดียวจบ)

คัดลอกข้อความด้านล่างไปวางแทนลิงก์เว็บเดิมในช่อง **System Instructions** ของ Google AI Studio (พร้อมเปิดสวิตช์ **URL Context**):

```markdown
### แหล่งข้อมูลอ้างอิงสดที่อัปเดตอัตโนมัติ (ใช้ URL Context อ่านตรงจากไฟล์ข้อความเหล่านี้เท่านั้น)
* **รายชื่อสมาชิกวุฒิสภาล่าสุด (ครบทุกคน):** https://shorthandsenate.github.io/senate-checker/data/senators.txt
* **ฐานข้อมูลคำทับศัพท์กิจวุฒิล่าสุด:** https://shorthandsenate.github.io/senate-checker/data/kitwut_terms.txt
* **คลังคำทับศัพท์ที่ผ่านการเช็กจริงจาก ๓ เว็บราชบัณฑิตฯ (แยกกลุ่มห้ามวงเล็บ/ต้องวงเล็บชัดเจน):** https://shorthandsenate.github.io/senate-checker/data/orst_verified.txt
* **ประกาศและหลักเกณฑ์อัปเดตเพิ่มเติม:** https://shorthandsenate.github.io/senate-checker/data/rules_update.txt
```

> **เคล็ดลับเพิ่มความแม่นยำใน AI Studio:** สามารถเปิดหน้า Dashboard ที่ `https://shorthandsenate.github.io/senate-checker/` เพื่อกดปุ่ม **"คัดลอกชุดลิงก์ทั้งหมดสำหรับ AI Studio"** ได้ในคลิกเดียว

---

## ๔. วิธีเช็กคำทับศัพท์ใหม่กับ ๓ เว็บราชบัณฑิตฯ (Local Dashboard)

เมื่อพบคำทับศัพท์ใหม่ในที่ประชุมและต้องการเช็กทั้ง ๓ เว็บราชบัณฑิตฯ + เพิ่มเข้า `orst_verified.txt`:

1. เปิดเทอร์มินัลในโฟลเดอร์โปรเจกต์แล้วรัน:
   ```bash
   npm run dashboard
   ```
2. เปิดเบราว์เซอร์ไปที่ `http://localhost:3000`
3. พิมพ์คำที่ต้องการตรวจ (เช่น `software`, `visa`, `บล็อกเชน | blockchain`) แล้วกด **ตรวจคำทับศัพท์**
4. กด **บันทึกคำที่ตรวจแล้วลง orst_verified.txt** แล้ว `git push` ขึ้น GitHub เพื่อให้ AI Studio รู้จักคำใหม่ทันที

หรือเพิ่มคำลงในไฟล์ `config/watch_words.txt` บน GitHub โดยตรง (๑ คำต่อ ๑ บรรทัด) แล้วรอรอบซิงก์อัตโนมัติตี ๒ (หรือกด **Run workflow** ในแท็บ Actions) ระบบจะเช็กกับ ๓ เว็บราชบัณฑิตฯ และอัปเดต `orst_verified.txt` ให้เองโดยไม่ต้องเปิดคอมพิวเตอร์ครับ

---

## ๕. ตัวเลือกเสริม: ซิงก์หลักเกณฑ์เพิ่มเติมจาก Google Docs / Google Sheets

หากต้องการอัปเดต `rules_update.txt` จาก Google Docs หรือ Google Sheets โดยไม่ต้องแก้ไฟล์ใน GitHub:
1. เผยแพร่ Google Doc/Sheet เป็นลิงก์ Export ข้อความ/CSV สาธารณะ
2. เพิ่ม Secret ชื่อ `RULES_REMOTE_TXT_URL` ใน GitHub → **Settings → Secrets and variables → Actions**
3. ระบบจะดึงข้อความล่าสุดมาอัปเดต `rules_update.txt` ให้อัตโนมัติทุกคืนครับ

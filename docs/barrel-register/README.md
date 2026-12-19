# Green Lane: barrel register handoff

Brought over from another chat (19 Dec 2026), to carry on inside the Green Lane conversation. Everything below so far is a **mock-up**: nothing saves to a database and nothing gets sent.

## The idea in one line
The sender lists the barrel's contents before it ships. The shipper checks and seals it. Customs gets an item-by-item list and a ready-made bill of sight (C.20) before the ship lands. It's a **feature of Green Lane**, not a separate brand, and it's **free** for senders and shippers.

## The three mock-ups (open them with the artifact tools)

| Page | Who uses it | Link | Slug |
|---|---|---|---|
| Barrel register | The sender (public, no login) | https://claude.ai/artifact/BpFEQmwSopx8t7qBpNb91u | 57941d34-76ef-4312-889e-f8c403d73bd4 |
| Shipper | Shipper staff in the US/UK warehouse | https://claude.ai/artifact/DxifNa1Hr73m7tDEkEWcqB | 68f53f02-9815-4e5e-a5ec-5594df0b574e |
| Customs | Customs officers, read-only plus their own actions | https://claude.ai/artifact/Hs4aiT9uzUBur33DL8LrkM | 888f9d36-175b-44cb-8dc5-64445a15c0fe |

All three use Green Lane's own look (the `:root` colours from askvincy.com/greenlane): green bar `#0b6b4c`, system font, white cards.

## 1. Sender page (barrel register)
- **One step per screen, five in all:**
  1. Who's sending
  2. Who it's going to (the receiver is the importer, so use the name on their ID)
  3. The package: type, marks and **one photo of the outside**
  4. What's inside
  5. Check and register
- **Navigation:** Back and Next buttons, a progress bar, and browser back/forward all work. Next won't move on until that screen's required fields are filled.
- **Contents:** item names come from a predictive list, and each name maps to a tariff heading behind the scenes. The headings are guesses and need confirming.
- **Bill of sight preview:** shown **only on the last screen**, as a final check.
- **Result:** a package number `GL-XXX-XXX` (from a 30-character alphabet) and a sheet of **6 proprietary QR codes** to tape on with clear tape.
  - The QR payload is `GLB1*<id>*<check>`. It isn't a URL, so only signed-in Green Lane scanners can read it.
- **No email or account needed.** The family at home doesn't scan anything; they already have the list.

## 2. Shipper page
- **Tabs:** Scan · Barrels · Manifest.
- **Scan:** scan the QR or type the number, and the sender's list opens.
- **Check:** the shipper ticks each line as seen and can change a quantity.
  - "Add item found" marks a line **added by shipper**, and that shows up for Customs.
- **Sign off:** weight, seal number and checked-by.
  - It **won't sign off until every line is ticked.**
  - Rule agreed: **no scan, no seal.**
  - "Sealed by" records **the company and the staff member**, since each person has their own login.
- **Accounts:** shippers sign up **as a company**, and the company admin adds staff logins (same as forwarders today).
- **Manifest tab:** vessel, voyage, container, sail date, loading and discharge ports.
  - Sealed packages drop in with a house waybill (`SWP-0042`…). Unchecked ones stay off the sailing.
  - **Bill of sight PDF** per barrel, plus "All bills of sight" for the sailing.
  - **Manifest XML** in Customs' **Awbolds degroupage** format.
    - It validates against `tests/fixtures/Awbolds-SVG.xsd`, and Green Lane's own `manifest-xml.js` parses it back cleanly.
    - Each barrel is its own `Bol_segment`, with the waybill, consignee, kg, `BA` package code and a short contents line. The full list goes on the attached bill of sight.
  - "Send pre-alert to Customs" button.

## 3. Customs page
- **Tabs, in process order:** **Arrivals** (before the ship lands) → **Scan** (on the floor or in the warehouse, on a tablet) → **Outbox** (getting files into ASYCUDA).
- **Arrivals:**
  - The officer **uploads the master manifest XML** from the shipping line. It handles both Awmds and Awbolds.
  - Green Lane matches each line to a registered package in this order:
    1. waybill
    2. GL code in the marks
    3. name only, flagged with a **Confirm match** button
  - Each matched line gets its **bill of sight and contents list** attached automatically. Unmatched lines show "usual process".
  - An **Examine** tick flags a package before it lands.
- **Scan:** scan the QR, and the bill of sight and contents come up, plus the exam flag if set.
- **Outbox:** each export is a whole sailing. It shows who exported it, from which tablet, when, and how many packages are flagged.
  - **Status:** Ready → Downloaded → Loaded into ASYCUDA.
  - Files can be downloaded one at a time or all as a zip, then marked loaded.
  - **File names:**
    - `Degroupage_<voyage>.xml`. It is **not** the master manifest; Customs already has that.
    - `<waybill>_<RECEIVER-NAME>_C20.pdf`
    - `<waybill>_<RECEIVER-NAME>_contents.pdf`
  - ASYCUDA doesn't care about the names; they're for the officer.
- **Officer identity:** comes from their login, so there's nothing to type. It can fill the "declared before me" part of the C.20. A digital sign-off is expected to be acceptable, since Customs is going paperless.

## How it gets into ASYCUDA
- **Now:** export the files, then upload them from a computer signed in to ASYCUDA. The XML goes in as the degroupage manifest, and the PDFs go on the **Attach** tab (today they scan a printed Word C.20).
- **Later:** an official link (ASYHUB or an API) once Customs agrees. The plan is to have it **ready to switch on**: data already in ASYCUDA's layout. This mock-up is meant to show Customs why they'd want that link.
- **Exam findings don't fit the manifest schema.** They live in ASYCUDA's inspection side, which officers fill in themselves. Ask Customs (Tae, or the Comptroller) for the inspection-side schema, not just the manifest.

## Codes
- `BA` = Barrel: **confirmed** (it's in `greenlane-data/codes.json`).
- **Ports:** VCKTN Kingstown, **VCBQU Port Elizabeth, Bequia**, **VCUNI Union Island**, VCCAN Canouan. The mock-up XML currently sends every barrel to VCKTN; that should be fixed by destination.
- **Location of goods:** `LOCATION_NAMES` in `greenlane-core.js` covers KTNCPA, TSHED, BEQPE, CANGB and others. **Barrels sit at the port's cargo sheds, never in bonds.** There are several cargo sheds at the port and **not all their codes are known yet.**
- `Bol_type_code 710` was copied from Customs' sample. **Confirm it with Delroy.**

## Where the shed and agency fit (decided at the end)
- The bill of sight is **drafted** when the sender registers. Ship, waybill and shed get filled in later as they become known.
- **The barrel agency adds the shed** when it does the degroupage. There's no broker for barrels.
- **Green Lane's existing "No entry" batches already do degroupage and bulk bills of sight for agencies.** That is the agency page. It needs to **pull in the registered packages and add the shed**, not a new page.

## Data model (agreed in outline)
- **Packages, not just barrels:** a type field covers barrel, box, bag and so on. Use "packages" in the code.
- **Tables:**
  - `packages`: sender, receiver, photo, QR id, status
  - `package_items`: item, qty, unit, tariff, added_by
  - `sailings`: vessel, voyage, container, ties packages to a manifest
  - an event log of who did what: shipper sign-offs, customs scans, matches, exam flags, exports
- **Security:**
  - The public page can **only create** a package.
  - Shippers see **only their own company's** packages.
  - Customs sees everything. It **can't change contents**, but can add its own actions: exam flags, confirming matches, marking exports loaded.

## Already built and tested (done in the other chat)
Each page was clicked through end to end with a headless browser, with **no page errors**.
- **Sender page:**
  - Restyled to Green Lane's look and split into 5 screens.
  - Tested: empty fields block Next, back and forward keep what was typed, the browser back button works, and registering produces a number and 6 QR codes. Back from the finished screen returns to step 5.
- **Shipper page:**
  - Tested: signing off is blocked until every line is ticked and the weight and seal are entered. Sealing adds the waybill. The manifest totals add up, and unchecked packages stay off.
  - Bill of sight per barrel and for the whole sailing.
  - The manifest XML **passes `xmllint` against `Awbolds-SVG.xsd`**, and `ManifestXml.parse()` reads it back as `degroupage` with every house correct.
- **Customs page:**
  - Tested: the sample manifest gives 5 lines: 3 matched (one by waybill, one by the code in the marks, one by name needing confirmation) and 2 with no list.
  - Exam flags, the contents and C.20 views and the Scan tab all work.
  - Exporting creates an Outbox entry named `Degroupage_CT-2651.xml` plus `SWP-0042_JOHN-JOSEPH_C20.pdf` and the matching contents files.
  - **Loading the shipper's own XML into Customs matched both barrels straight away.**
- **Mock-up limits:**
  - Downloads and "Save as PDF" only show the documents on screen (artifacts can't save files).
  - Data lives in page memory; the sender page keeps drafts on the device only.
  - The sample shipper is "Swift Pac · Brooklyn warehouse", with officer and checker names invented.

## Source files
The three pages are single self-contained HTML files, attached alongside this note:
- `barrel-register.html` (sender)
- `shipper.html`
- `customs.html`

Each one can also be opened with `read_artifact` using the slugs above.
- The sender page loads `qrcode-generator 1.4.4` from cdnjs.
- The shipper XML builder is `manXml()`. Customs matching is `match()`, and its parser is `parse()`.

## Still to decide or do
1. Wire the pages into Green Lane's Supabase (the tables above, with row-level security).
2. Hook registered packages into the No-entry batch degroupage flow, with a shed picker.
3. A Customs exam-result field. Keep Green Lane's own record or a note on the PDF until the inspection schema arrives.
4. Optional: let a supervisor assign packages to officers.
5. **Ask Delroy or Tae:**
   - the port cargo shed codes
   - `Bol_type_code`
   - how much ahead Customs gets the manifest
   - one degroupage file per voyage or per agency
   - any PDF size limit on Attach
6. Confirm the tariff headings in the item list.
7. **Rollout:** get one shipper using it first. Customs will only make it mandatory after it's seen working.

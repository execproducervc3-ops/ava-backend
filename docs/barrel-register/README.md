# Green Lane: barrel register handoff

Brought over from another chat (19 Dec 2026), to carry on inside the Green Lane conversation. Everything below so far is a **mock-up**: nothing saves to a database and nothing gets sent.

## The idea in one line
The sender lists the barrel's contents before it ships. The shipper checks and seals it. Customs gets an item-by-item list and a ready-made bill of sight (C.20) before the ship lands. It's a **feature of Green Lane**, not a separate brand, and it's **free** for senders and shippers.

## Why: the reasoning behind each decision
**The problem it solves.** Today a barrel shows up in SVG described only as "personal effects" or "food and clothing", on one line of the shipping line's manifest. Customs learns what's inside only by opening it, or from a Word bill of sight the agency types, prints, gets signed and scans into ASYCUDA. That means slow clearance at Christmas, a lot of manual typing, and no way to plan exams before the ship docks. The sender is the one person who knows exactly what's inside, so the list should start with them, at the moment they pack it.

**Why it's free, and a feature of Green Lane.**
- Families and shippers won't pay for something new, and every barrel that isn't registered weakens the whole idea.
- Free removes the reason to say no.
- The value shows up at Customs and at the agencies, which is where Green Lane already earns.
- Keeping it inside Green Lane, not a new brand, means one product, one login system, and the trust Green Lane already has with brokers and Customs.

**Why it's built this way to get ASYCUDA integration.**
- Customs won't give an outside system a link into ASYCUDA just because someone asks.
- So the plan is to make the files land cleanly in their own formats (Awbolds XML that passes their schema, and C.20 PDFs for the Attach tab), and save officers real hours first.
- Once they see that, an official link (ASYHUB or an API) becomes the obvious next step for *them*.
- The data is already in ASYCUDA's layout, so switching the link on later is just plumbing.
- Rohan's view: this is the lever that gets Green Lane integrated.

**Why the sender page has no login or email.**
- Senders are often older and doing this once a year, so any sign-up loses them.
- The page can only *create* a package, so there's nothing to protect behind a login.
- One barrel photo, not a photo of every item: per-item photos were judged too much work.

**Why one step per screen, with the bill of sight only at the end.**
- The first version put everything on one page with a live C.20 beside it. Rohan felt it was too much for a customer to take in.
- Five short screens with Back and Next are easier on a phone.
- The C.20 is still shown once, as a final check, so the sender sees what Customs will see.

**Why proprietary QR codes, six per barrel, on clear tape.**
- The code holds only a Green Lane reference, not a link or any personal data, so a stranger scanning it learns nothing. Only signed-in Green Lane scanners can open it.
- Six copies, because barrels get stacked and turned, so a code is always visible.
- Clear tape protects them in transit.
- The family at home doesn't need to scan, because they already have the list.

**Why the shipper checks every line ("no scan, no seal").**
- A list written by the sender alone isn't trustworthy enough for Customs.
- The shipper scanning the barrel, ticking each line and sealing it is what turns a family's list into something an officer can rely on.
- Making the scan part of sealing means it can't be skipped.
- Items the shipper adds are marked separately, so Customs can see where the list and the barrel didn't agree.

**Why shippers sign up as a company with staff logins.**
- If something goes missing or is wrong, you need to know which person checked the barrel, not just which company.
- This mirrors how forwarders already work in Green Lane.

**Why Customs uploads the master manifest.**
- Customs already gets the shipping line's manifest before the ship arrives, but it only says something like "1 barrel, personal effects".
- Uploading it into Green Lane lets each manifest line be matched to the registered package. Then the itemised list and the bill of sight are attached automatically, ahead of time, without anyone typing.
- That's what lets officers do the pre-work: plan exams, and have bills of sight ready before the ship docks.

**Why the matching works in that order.**
- The waybill is the most reliable match.
- Next is the GL code in the marks, because shippers often write it on.
- Name alone can be wrong (two people with the same name), so name-only matches are flagged for an officer to confirm rather than trusted.

**Why three Customs tabs: Arrivals, Scan, Outbox.**
- They follow the real order of work: before the ship lands, on the floor, then into ASYCUDA.

**Why there's an Outbox.**
- Officers walk the warehouse with a tablet, but the tablet may not be the computer signed in to ASYCUDA.
- The Outbox lets the tablet export and the ASYCUDA computer download, with a clear status (ready, downloaded, loaded) and a record of who did what.

**Why the officer types nothing.**
- Their identity comes from their login. It stamps every scan, flag and export, and can fill the "declared before me" part of the C.20.
- A digital sign-off is expected to be fine, as Customs is moving to paperless.

**Why the files are named the way they are.**
- ASYCUDA ignores file names; they're only for the officer.
- The waybill plus the receiver's name makes the right file obvious at a glance.
- The XML is "Degroupage", not "master manifest", because Customs already has the master. This file is the split that gives each barrel its own line, so it has a line for its bill of sight to sit on.

**Why bills of sight are PDFs and the manifest is XML.**
- ASYCUDA loads manifests as XML, but attachments go on the Attach tab as scans, usually PDF.
- Delroy's sample was a Word .doc only because that's how it gets typed before printing.
- Green Lane makes the PDF directly: no printing, no scanning.

**Why exam findings stay in Green Lane for now.**
- The manifest schema has no place for them. They live in ASYCUDA's inspection side, which officers fill in themselves.
- Until Customs shares that schema, Green Lane keeps its own record.

**Why it's "packages", not "barrels".**
- Barrels are the common case, but boxes and bags go the same way.
- A type field keeps it one system.

**Why the barrel agency adds the shed, through the existing No-entry batches.**
- The bill of sight is drafted when the sender registers, but the ship, the waybill and the shed aren't known yet.
- Barrels never go to bonds. They sit at the port's cargo sheds, and the agency doing the degroupage knows which one.
- Green Lane's No-entry batches already do degroupage and bulk bills of sight for agencies. So the agency side is an extension of that flow, not a new page.
- Shed codes are partly known; the rest come from Delroy or Tae, or get learned from manifests.

**Why the rollout starts with one shipper.**
- The technology isn't the risk; people are. Shippers in New York need to actually scan every barrel during the Christmas rush.
- Customs will only make it mandatory once they've seen it working, so one shipper doing it well is the proof.

**Why it was handed over to this chat.**
- The idea was worked out in a separate chat (it started from a broker conversation and grew).
- The real build belongs in the Green Lane chat, which knows the codebase, the existing batch, degroupage and C.20 flows, and the history with Delroy, Tae and Customs.

## Changed since the handoff (19 Dec 2026)
- **The shipper prints the codes, not the sender.** The sender registers and gets only the package number (`GL-XXX-XXX`), which they write on the barrel in marker or show on their phone. The shipper looks it up by that number, checks every line, weighs and seals it, and **only then** prints the sheet of codes: plain A4 or A5 paper, six codes to a sheet, cut out and taped on with clear tape. No check, no codes: a barrel can't carry Green Lane codes unless a shipper has checked it.
- **Built:** the tables (`gl_package`, `gl_package_item`, `gl_sailing`, `gl_package_event`) in the Green Lane Supabase project, with row-level security on and no public access; the server actions (`pkgRegister` public and capped per connection per day, `pkgGet`, `pkgSeal`, `pkgList`, `pkgFlag`, `pkgMatch`, `pkgAttach`, `pkgPhoto`) in `greenlane-packages.js`; and the No entry batch hook (shed box and "Find registered packages"). Shipper and Customs companies are ordinary Green Lane companies on the plans `shipper` and `customs`, kept to the register. Tests: `tests/packages.js`, plus a registered package's contents in `tests/fuzz-barrels.js`.
- **Sailings (built):** when a container is loaded the shipper enters the **master bill** from the shipping line and **ticks which sealed barrels went in it**; unticked ones stay for the next container. Each barrel gets house waybill `GL` + its number. Green Lane builds the degroupage (Awbolds) with the same builder the batch page uses; it passes `Awbolds-SVG.xsd` with xmllint, and every barrel's place of unloading is the container's discharge port (usually Kingstown), with the island it goes on to (Bequia, Union Island...) in the consignee's address. That follows Delroy's own bills of sight: a Bequia barrel shows Kingstown as its port of importation and Bequia only in the address. Green Lane does **not** make the master bill or the shipping line's own manifest: those are the carrier's. Actions `pkgSailingSave`, `pkgSailing`, `pkgSailingXml`, `pkgSailings`.
- **Weight check (built):** at sealing, Green Lane estimates what the barrel should weigh from its list (rough weights per item, plus the empty barrel) and compares it with the scale. Much heavier (more than 1.75 times the estimate plus 30 lb, e.g. rims under clothes) or much lighter than listed is flagged for Customs, on the package and in the No entry batch row. Only big gaps are flagged, since the estimates are rough.
- **Ask Delroy to confirm:** the unloading port is the container's (as built, from his 2017 sample), not the island.
- **Mock-ups updated to match:** the shipper page has no camera any more. Its first tab is **Find**: type the number the sender wrote on the barrel. **Sign off, seal and print codes** opens the sheet of six codes (A4, print, cut, tape), and a sealed barrel can print its sheet again. The sender page gives only the number, with the steps: write it on the barrel, take it to the shipper, the shipper prints the codes.
- **Not yet:** the three pages still run on sample data; next is pointing them at these actions. The shipper mock-up now shows the master bill box, barrel picking and weight flags.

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

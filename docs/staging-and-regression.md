# Staging and the regression set

## Staging: the preview site
Every pull request gets its own preview site from Netlify (`deploy-preview-<number>--exquisite-empanada-841a01.netlify.app`).
Previews and branch deploys run with `AVA_ENV=preview` (set in `netlify.toml`). In that mode:
- nothing is written to the live health log (so no false Telegram alerts), the usage numbers, or the intent counts;
- nothing is sent through the live WhatsApp number (the reply comes back in the response instead);
- scheduled functions do not run (Netlify only runs them on the live site).

A preview still reads the live Supabase data and shares the Netlify blob stores. It is safe for asking questions and trying
replies. It is NOT a full copy: admin actions on a preview would change live data. For that, a second Supabase project with
its own environment values scoped to "Deploy Previews" would be needed.

## The regression set: `tools/qa`
72 questions in `questions.json`: the everyday ones, plus "hard" ones (`"hard": true`, with a `cat`): injection, honesty,
money, safety, privacy, politics, currency, ambiguity, typos, dialect, WhatsApp length, lottery off WhatsApp.
Each says what the answer must and must not contain, and why.

    node tools/qa/run.js --url <site>/.netlify/functions/ava-chat            ask everything
    node tools/qa/run.js --hard --cat injection,money                        a part
    node tools/qa/run.js --baseline tools/qa/baseline.json                   compare: exit 1 only if something got WORSE
    node tools/qa/run.js --save-baseline tools/qa/baseline.json              record the current answers as the baseline

"Worse" means it passed in the baseline and now fails twice in a row (the model varies a little). A question that already
failed in the baseline is a known gap, not a regression. Set `ADMIN_SECRET` and the run is not counted as real usage.
A new question starts with no baseline entry: it is reported as "new", and it joins the baseline on the next save.

## On every pull request (GitHub Actions)
- **Tests**: all offline tests (`node tests/run-all.js`). Mondays it also runs the long fuzz tests (`--slow`).
- **Ask AVA**: waits for the preview site, asks the set, compares to the baseline. Needs the repository secret `ADMIN_SECRET`.
  First time: Actions > Ask AVA > Run workflow > tick "Save this run as the baseline".

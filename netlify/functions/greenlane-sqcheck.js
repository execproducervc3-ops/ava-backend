// TEMPORARY diagnostic (removed right after): reports how the live function reads the Square settings.
// No secrets: the env string, which SDK URL it selects, the App ID kind/prefix (the App ID is a public
// client value anyway), and booleans for whether the location and token are set.
const C = require('./greenlane-credits');
exports.handler = async () => {
  const raw = process.env.SQUARE_ENV;
  const sq = C.square();
  const appId = (process.env.SQUARE_APPLICATION_ID || '').trim();
  const body = {
    trimFixLive: true,                       // if this key is missing, the deploy with the fix isn't live yet
    SQUARE_ENV_raw: JSON.stringify(raw),     // shows exact value incl. hidden spaces/newlines, or null if unset
    computedEnv: sq ? sq.env : '(square() returned null — a value is missing)',
    sdk: sq ? (sq.sdk.includes('sandbox') ? 'sandbox' : 'production') : null,
    appIdKind: appId.startsWith('sandbox-sq0idb') ? 'sandbox' : appId.startsWith('sq0idp') ? 'production' : (appId ? 'other/unknown prefix' : 'NOT SET'),
    appIdPrefix: appId.slice(0, 14),
    locationSet: !!(process.env.SQUARE_LOCATION_ID || '').trim(),
    tokenSet: !!(process.env.SQUARE_ACCESS_TOKEN || '').trim(),
  };
  return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body, null, 1) };
};

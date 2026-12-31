// Scheduled every minute: sends each company's new Waybill Status messages to its push addresses (greenlane-hooks.js).
// Idle when no company has an address.
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const HOOKS = require('./greenlane-hooks');

exports.handler = async (event) => {
  try { connectLambda(event); } catch (e) {}
  const st = gl.store(getStore);
  const report = await HOOKS.deliver(st);
  const sent = report.reduce((s, r) => s + (r.sent || 0), 0), failed = report.filter((r) => r.error).length;
  if (report.length) console.log(`hooks: ${report.length} address(es), ${sent} message(s) sent, ${failed} failing`);
  return { statusCode: 200, body: JSON.stringify({ addresses: report.length, sent, failed }) };
};

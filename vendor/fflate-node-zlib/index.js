// Drop-in for the two fflate functions @picsart/ai-sdk imports, backed by
// Node's built-in zlib. fflate's deflateSync/inflateSync are *raw* DEFLATE
// (RFC 1951, no zlib/gzip header), which is exactly deflateRawSync /
// inflateRawSync — so tokens stay interchangeable with fflate-produced ones.
//
// Wired in via package.json `overrides.fflate`. If the SDK starts importing
// any other fflate export, the tsup build fails on the missing export — add
// it here rather than dropping the override.
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const toUint8 = (buf) => new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);

/** @param {Uint8Array} data @param {{ level?: number }} [opts] @returns {Uint8Array} */
export function deflateSync(data, opts) {
  const level = opts && typeof opts.level === 'number' ? opts.level : 6;
  return toUint8(deflateRawSync(data, { level }));
}

/** @param {Uint8Array} data @returns {Uint8Array} */
export function inflateSync(data) {
  return toUint8(inflateRawSync(data));
}

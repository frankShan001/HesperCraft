'use strict';

const path = require('node:path');
const { validPushEvent } = require('./push-sender');
const { readPrivateJson, writePrivateJson } = require('./private-state-file');

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_PENDING = 1000;
const MAX_SENT_IDS = 4096;
const MAX_SENT_RANGES = 50000;
const MAX_ATTEMPTS = 3;

function safeEvent(event) {
  return validPushEvent(event) &&
    (event.ownerId === undefined || (typeof event.ownerId === 'string' && ID.test(event.ownerId))) &&
    (event.deviceId === undefined || (typeof event.deviceId === 'string' && ID.test(event.deviceId)));
}

function taskSeq(eventId) {
  const match = /^task:([0-9]+)$/.exec(eventId);
  if (!match) return null;
  const seq = Number(match[1]);
  return Number.isSafeInteger(seq) && seq > 0 ? seq : null;
}

function hasSentSeq(ranges, seq) {
  let low = 0, high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1, [start, end] = ranges[mid];
    if (seq < start) high = mid - 1;
    else if (seq > end) low = mid + 1;
    else return true;
  }
  return false;
}

function addsSentRange(ranges, seq) {
  let low = 0, high = ranges.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (ranges[mid][0] < seq) low = mid + 1;
    else high = mid;
  }
  return !(low > 0 && ranges[low - 1][1] + 1 >= seq) &&
    !(low < ranges.length && ranges[low][0] - 1 <= seq);
}

function rememberSentSeq(ranges, seq) {
  let at = 0;
  while (at < ranges.length && ranges[at][1] < seq - 1) at++;
  let start = seq, end = seq, count = 0;
  while (at + count < ranges.length && ranges[at + count][0] <= end + 1) {
    start = Math.min(start, ranges[at + count][0]);
    end = Math.max(end, ranges[at + count][1]);
    count++;
  }
  ranges.splice(at, count, [start, end]);
}

class NotificationOutbox {
  constructor({ filePath, sender, clock = () => Date.now() } = {}) {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !sender ||
        typeof sender.send !== 'function') throw new Error('E_PUSH_OUTBOX_INIT');
    this.filePath = filePath;
    this.sender = sender;
    this.clock = clock;
    this.state = null;
    this.writeUncertain = false;
    this.queue = Promise.resolve();
    this.draining = false;
  }

  serialized(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  async load() {
    if (this.state) return;
    const parsed = await readPrivateJson(this.filePath, 4000000, 'E_PUSH_OUTBOX_READ');
    if (parsed === undefined) {
      this.state = { version: 2, taskHighWaterSeq: 0, sentIds: [], sentTaskSeqRanges: [], items: [] };
      return;
    }
    if (![1, 2].includes(parsed?.version) || !Number.isSafeInteger(parsed.taskHighWaterSeq) ||
        parsed.taskHighWaterSeq < 0 || !Array.isArray(parsed.sentIds) ||
        parsed.sentIds.length > MAX_SENT_IDS || !Array.isArray(parsed.items) ||
        (parsed.version === 2 && (!Array.isArray(parsed.sentTaskSeqRanges) ||
          parsed.sentTaskSeqRanges.length > MAX_SENT_RANGES ||
          !parsed.sentTaskSeqRanges.every((range, index) => Array.isArray(range) && range.length === 2 &&
            Number.isSafeInteger(range[0]) && range[0] > 0 && Number.isSafeInteger(range[1]) &&
            range[1] >= range[0] && (index === 0 || parsed.sentTaskSeqRanges[index - 1][1] + 1 < range[0])))) ||
        parsed.items.length > MAX_PENDING || !parsed.sentIds.every(id => typeof id === 'string' && ID.test(id)) ||
        !parsed.items.every(item => safeEvent(item) && Number.isSafeInteger(item.attempts) &&
          item.attempts >= 0 && item.attempts <= MAX_ATTEMPTS &&
          Number.isSafeInteger(item.nextAt) && item.nextAt >= 0 &&
          ['pending', 'retry', 'inflight', 'dead'].includes(item.state)))
      throw new Error('E_PUSH_OUTBOX_READ');
    if (parsed.version === 1) {
      parsed.version = 2;
      parsed.sentTaskSeqRanges = [];
      for (const sentId of parsed.sentIds) {
        const seq = taskSeq(sentId);
        if (seq !== null) rememberSentSeq(parsed.sentTaskSeqRanges, seq);
      }
    }
    for (const item of parsed.items) if (item.state === 'inflight') item.state = 'retry';
    this.state = parsed;
  }

  async save() {
    if (this.writeUncertain) throw new Error('E_PUSH_OUTBOX_WRITE');
    await writePrivateJson(this.filePath, this.state, 4000000, 'E_PUSH_OUTBOX_WRITE');
  }

  recoverWrite(previous, error) {
    this.state = error.committed ? null : previous;
    if (error.committed) this.writeUncertain = true;
  }

  async status() {
    return this.serialized(async () => {
      await this.load();
      const pending = this.state.items.filter(item => item.state !== 'dead').length;
      const dead = this.state.items.length - pending;
      return { pending, dead, taskHighWaterSeq: this.state.taskHighWaterSeq };
    });
  }

  async continuityHighWater() {
    return this.serialized(async () => {
      if (this.writeUncertain) throw new Error('E_PUSH_OUTBOX_WRITE');
      await this.load();
      let highest = this.state.taskHighWaterSeq;
      for (const range of this.state.sentTaskSeqRanges) highest = Math.max(highest, range[1]);
      for (const sentId of this.state.sentIds) highest = Math.max(highest, taskSeq(sentId) || 0);
      for (const item of this.state.items) highest = Math.max(highest, taskSeq(item.id) || 0);
      return highest;
    });
  }

  async statusForScope(ownerId, deviceId) {
    if (typeof ownerId !== 'string' || typeof deviceId !== 'string' ||
        !ID.test(ownerId) || !ID.test(deviceId)) throw new Error('E_PUSH_SCOPE');
    return this.serialized(async () => {
      await this.load();
      const items = this.state.items.filter(item => item.ownerId === ownerId && item.deviceId === deviceId);
      return { pending: items.filter(item => item.state !== 'dead').length,
        dead: items.filter(item => item.state === 'dead').length };
    });
  }

  async removeScope(ownerId, deviceId) {
    if (typeof ownerId !== 'string' || typeof deviceId !== 'string' ||
        !ID.test(ownerId) || !ID.test(deviceId)) throw new Error('E_PUSH_SCOPE');
    return this.serialized(async () => {
      await this.load();
      const before = this.state.items.length;
      const previous = structuredClone(this.state);
      this.state.items = this.state.items.filter(item => item.ownerId !== ownerId || item.deviceId !== deviceId);
      if (this.state.items.length !== before) {
        try { await this.save(); }
        catch (error) { this.recoverWrite(previous, error); throw error; }
      }
      return before - this.state.items.length;
    });
  }

  async replaceTokenForScope(ownerId, deviceId, token) {
    if (typeof ownerId !== 'string' || typeof deviceId !== 'string' ||
        !ID.test(ownerId) || !ID.test(deviceId) || typeof token !== 'string' || token.length < 40)
      throw new Error('E_PUSH_SCOPE');
    return this.serialized(async () => {
      await this.load();
      let changed = 0;
      const previous = structuredClone(this.state);
      for (const item of this.state.items) if (item.ownerId === ownerId && item.deviceId === deviceId &&
          item.state !== 'dead' && item.token !== token) {
        item.token = token;
        if (item.state !== 'inflight') { item.state = 'pending'; item.nextAt = this.clock(); }
        changed++;
      }
      if (changed) {
        try { await this.save(); }
        catch (error) { this.recoverWrite(previous, error); throw error; }
      }
      return changed;
    });
  }

  async enqueue(event) {
    return this.serialized(async () => {
      if (this.writeUncertain) return { accepted: false, code: 'E_PUSH_OUTBOX_WRITE' };
      await this.load();
      if (!safeEvent(event)) return { accepted: false, code: 'E_PUSH_EVENT' };
      const seq = taskSeq(event.id);
      if (event.id.startsWith('task:') && seq === null) return { accepted: false, code: 'E_PUSH_EVENT' };
      if ((seq !== null && hasSentSeq(this.state.sentTaskSeqRanges, seq)) ||
          this.state.sentIds.includes(event.id) || this.state.items.some(item => item.id === event.id))
        return { accepted: false, code: 'PUSH_DUPLICATE' };
      if (seq !== null && this.state.sentTaskSeqRanges.length >= MAX_SENT_RANGES &&
          addsSentRange(this.state.sentTaskSeqRanges, seq))
        return { accepted: false, code: 'E_PUSH_SENT_INDEX_FULL' };
      if (this.state.items.length >= MAX_PENDING) return { accepted: false, code: 'E_PUSH_OUTBOX_FULL' };
      const previous = structuredClone(this.state);
      if (seq !== null) this.state.taskHighWaterSeq = Math.max(this.state.taskHighWaterSeq, seq);
      this.state.items.push({ id: event.id, token: event.token, kind: event.kind,
        ownerId: event.ownerId, deviceId: event.deviceId,
        target: structuredClone(event.target), attempts: 0, nextAt: this.clock(), state: 'pending', code: '' });
      try { await this.save(); }
      catch (error) {
        this.recoverWrite(previous, error);
        return { accepted: false, code: 'E_PUSH_OUTBOX_WRITE' };
      }
      return { accepted: true, code: 'PUSH_QUEUED' };
    });
  }

  async take() {
    return this.serialized(async () => {
      await this.load();
      const now = this.clock();
      const item = this.state.items.find(value => ['pending', 'retry'].includes(value.state) && value.nextAt <= now);
      if (!item) return null;
      if (taskSeq(item.id) !== null && this.state.sentTaskSeqRanges.length >= MAX_SENT_RANGES &&
          addsSentRange(this.state.sentTaskSeqRanges, taskSeq(item.id)))
        return { capacityError: true };
      const previous = structuredClone(this.state);
      item.state = 'inflight';
      try { await this.save(); }
      catch (error) { this.recoverWrite(previous, error); throw error; }
      return structuredClone(item);
    });
  }

  async finish(id, result) {
    return this.serialized(async () => {
      await this.load();
      const index = this.state.items.findIndex(item => item.id === id && item.state === 'inflight');
      if (index < 0) return;
      const previous = structuredClone(this.state);
      const item = this.state.items[index];
      if (result.disposition === 'accepted') {
        const seq = taskSeq(id);
        if (seq !== null) rememberSentSeq(this.state.sentTaskSeqRanges, seq);
        this.state.sentIds.push(id);
        this.state.sentIds = this.state.sentIds.slice(-MAX_SENT_IDS);
        this.state.items.splice(index, 1);
      } else if (result.disposition === 'blocked') {
        item.state = 'pending';
        item.code = result.code;
        item.nextAt = this.clock();
      } else if (result.disposition === 'retry' && item.attempts + 1 < MAX_ATTEMPTS) {
        item.attempts++;
        item.state = 'retry';
        item.code = result.code;
        item.nextAt = this.clock() + Math.min(3600000, 60000 * 2 ** (item.attempts - 1));
      } else {
        item.attempts++;
        item.state = 'dead';
        item.code = result.disposition === 'retry' ? 'E_PUSH_RETRIES_EXHAUSTED' : result.code;
        item.nextAt = 0;
      }
      try { await this.save(); }
      catch (error) { this.recoverWrite(previous, error); throw error; }
    });
  }

  async drain(limit = 10) {
    if (this.writeUncertain) return { processed: 0, code: 'E_PUSH_OUTBOX_WRITE' };
    if (this.draining) return { processed: 0, code: 'PUSH_DRAIN_BUSY' };
    this.draining = true;
    let processed = 0;
    let code = 'PUSH_IDLE';
    try {
      for (let count = 0; count < Math.min(50, Math.max(1, limit)); count++) {
        const item = await this.take();
        if (!item) break;
        if (item.capacityError) { code = 'E_PUSH_SENT_INDEX_FULL'; break; }
        let result;
        try { result = await this.sender.send(item); }
        catch { result = { disposition: 'retry', code: 'E_PUSH_TRANSPORT' }; }
        if (!result || !['accepted', 'blocked', 'retry', 'permanent'].includes(result.disposition))
          result = { disposition: 'permanent', code: 'E_PUSH_SENDER_RESULT' };
        await this.finish(item.id, result);
        processed++;
        code = result.code;
        if (result.disposition === 'blocked') break;
      }
      return { processed, code };
    } finally { this.draining = false; }
  }
}

module.exports = { NotificationOutbox };

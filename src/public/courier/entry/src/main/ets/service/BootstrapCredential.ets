import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { fileIo } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { CourierCredential } from './TunnelService';

interface Envelope {
  version: number;
  keyId: string;
  ciphertext: string;
}

export interface EnrollmentResult {
  credential?: CourierCredential;
  imported: boolean;
}

export interface BootstrapTicket {
  version: number;
  code: string;
  ownerId: string;
  deviceId: string;
  fingerprint: string;
  attempted: boolean;
}

function enrollmentError(code: string, action: string): Error {
  return new Error(code + '：' + action);
}

function validCredential(value: CourierCredential): boolean {
  const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  return !!value && typeof value === 'object' && value.version === 2 && value.role === 'courier' &&
    typeof value.credentialId === 'string' && typeof value.ownerId === 'string' &&
    typeof value.deviceId === 'string' && (value.clientDeviceId === undefined || (typeof value.clientDeviceId === 'string' && id.test(value.clientDeviceId))) &&
    id.test(value.credentialId) && id.test(value.ownerId) && id.test(value.deviceId) &&
    typeof value.token === 'string' && value.token.length >= 16 && value.token.length <= 1024;
}

async function boundedFile(path: string, limit: number): Promise<Uint8Array> {
  let file: fileIo.File | undefined;
  try {
    const stat = await fileIo.stat(path);
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new Error('E_FILE_SIZE');
    file = await fileIo.open(path, fileIo.OpenMode.READ_ONLY);
    const data = new Uint8Array(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const part = new ArrayBuffer(data.length - offset);
      const count = await fileIo.read(file.fd, part);
      if (count < 1) throw new Error('E_FILE_SHORT');
      data.set(new Uint8Array(part, 0, count), offset);
      offset += count;
    }
    return data;
  } catch {
    throw enrollmentError('E_ENROLLMENT_FILE', '设备初始化文件不完整，请在开发机重新写入。');
  } finally {
    if (file) await fileIo.close(file).catch(() => {});
  }
}

export async function readBootstrapTicket(context: common.UIAbilityContext,
                                          pref: preferences.Preferences): Promise<BootstrapTicket | undefined> {
  const path = context.filesDir + '/factory-bootstrap-ticket.json';
  try {
    if (!(await fileIo.access(path))) return undefined;
  } catch {
    throw enrollmentError('E_TICKET_FILE', '无法检查设备初始化票据，请由开发机检查。');
  }
  const data = await boundedFile(path, 2048);
  let value: BootstrapTicket;
  try { value = JSON.parse(new util.TextDecoder('utf-8').decodeToString(data)) as BootstrapTicket; }
  catch { throw enrollmentError('E_TICKET_FORMAT', '设备初始化票据不完整，请由开发机重新写入。'); }
  const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  if (!value || value.version !== 1 || typeof value.code !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.code) ||
      typeof value.ownerId !== 'string' || typeof value.deviceId !== 'string' ||
      !id.test(value.ownerId) || !id.test(value.deviceId)) {
    throw enrollmentError('E_TICKET_FORMAT', '设备初始化票据格式无效，请由开发机重新写入。');
  }
  let fingerprint = '';
  try {
    const md = cryptoFramework.createMd('SHA256');
    await md.update({ data: new util.TextEncoder().encodeInto(value.code) });
    const digest = (await md.digest()).data;
    for (let i = 0; i < digest.length; i++) fingerprint += digest[i].toString(16).padStart(2, '0');
  } catch {
    throw enrollmentError('E_TICKET_HASH', '无法检查设备初始化票据，请重试。');
  }
  let attempted: preferences.ValueType;
  try { attempted = await pref.get('courierTicketAttempt', ''); }
  catch { throw enrollmentError('E_TICKET_STORED', '无法读取设备票据状态，请检查本机存储。'); }
  return { version: 1, code: value.code, ownerId: value.ownerId, deviceId: value.deviceId,
    fingerprint, attempted: attempted === fingerprint };
}

export async function removeBootstrapTicket(context: common.UIAbilityContext): Promise<void> {
  const path = context.filesDir + '/factory-bootstrap-ticket.json';
  try { if (await fileIo.access(path)) await fileIo.unlink(path); }
  catch { throw enrollmentError('E_TICKET_CLEANUP', '凭证已保存，但票据未能清理；请重启后检查。'); }
}

async function cleanup(paths: string[]): Promise<void> {
  try {
    for (const path of paths) {
      if (await fileIo.access(path)) await fileIo.unlink(path);
    }
  } catch {
    throw enrollmentError('E_ENROLLMENT_CLEANUP', '凭证已保存，但初始化文件清理失败；请重启后重试。');
  }
}

async function writeKey(path: string, data: Uint8Array): Promise<void> {
  let file: fileIo.File | undefined;
  try {
    file = await fileIo.open(path, fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
    let offset = 0;
    while (offset < data.length) {
      const bytes = data.buffer.slice(data.byteOffset + offset, data.byteOffset + data.byteLength) as ArrayBuffer;
      const count = await fileIo.write(file.fd, bytes);
      if (count < 1) throw new Error('E_FILE_WRITE');
      offset += count;
    }
    await fileIo.fsync(file.fd);
  } catch {
    throw new Error('E_FILE_WRITE');
  } finally {
    if (file) await fileIo.close(file).catch(() => {});
  }
}

async function ensureBootstrapKeys(privatePath: string, publicPath: string): Promise<void> {
  let privateExists = false;
  let publicExists = false;
  try {
    privateExists = await fileIo.access(privatePath);
    publicExists = await fileIo.access(publicPath);
  } catch {
    throw enrollmentError('E_ENROLLMENT_KEYGEN', '无法检查设备初始化密钥，请由开发机检查。');
  }
  if (privateExists && publicExists) return;
  if (privateExists || publicExists) {
    throw enrollmentError('E_ENROLLMENT_KEY_STATE', '设备密钥文件不完整，请由开发机检查后恢复。');
  }
  const privateTemp = privatePath + '.tmp';
  const publicTemp = publicPath + '.tmp';
  let privateDer: Uint8Array | undefined;
  let keys: cryptoFramework.KeyPair | undefined;
  try {
    if (await fileIo.access(privateTemp)) await fileIo.unlink(privateTemp);
    if (await fileIo.access(publicTemp)) await fileIo.unlink(publicTemp);
    const generator = cryptoFramework.createAsyKeyGenerator('RSA3072');
    keys = await generator.generateKeyPair();
    const publicDer = keys.pubKey.getEncoded().data;
    privateDer = keys.priKey.getEncoded().data;
    if (publicDer.length < 300 || publicDer.length > 2048 ||
        privateDer.length < 1000 || privateDer.length > 8192) throw new Error('E_KEY_FORMAT');
    await writeKey(privateTemp, privateDer);
    await writeKey(publicTemp, publicDer);
    await fileIo.rename(privateTemp, privatePath);
    await fileIo.rename(publicTemp, publicPath);
  } catch {
    throw enrollmentError('E_ENROLLMENT_KEYGEN', '设备无法生成初始化密钥，请重启后由开发机检查。');
  } finally {
    if (privateDer) privateDer.fill(0);
    if (keys) keys.priKey.clearMem();
    for (const path of [privateTemp, publicTemp]) {
      try { if (await fileIo.access(path)) await fileIo.unlink(path); } catch {}
    }
  }
}

async function loadEnrollment(context: common.UIAbilityContext,
                              pref: preferences.Preferences): Promise<EnrollmentResult> {
  const privatePath = context.filesDir + '/factory-bootstrap-key.der';
  const publicPath = context.filesDir + '/factory-bootstrap-public.der';
  const envelopePath = context.filesDir + '/factory-bootstrap-envelope.json';
  const paths = [privatePath, publicPath, envelopePath,
    context.filesDir + '/factory-bootstrap-ticket.json',
    privatePath + '.tmp', publicPath + '.tmp'];
  let saved: preferences.ValueType;
  try { saved = await pref.get('courierCredential', ''); }
  catch { throw enrollmentError('E_ENROLLMENT_STORED', '无法读取本机凭证，请检查设备存储。'); }
  if (typeof saved === 'string' && saved) {
    let credential: CourierCredential;
    try { credential = JSON.parse(saved) as CourierCredential; }
    catch { throw enrollmentError('E_ENROLLMENT_STORED', '本机凭证异常，请由开发机重新初始化。'); }
    if (!validCredential(credential)) throw enrollmentError('E_ENROLLMENT_STORED', '本机凭证异常，请由开发机重新初始化。');
    await cleanup(paths);
    return { credential, imported: false };
  }
  let exists: boolean;
  try { exists = await fileIo.access(envelopePath); }
  catch { throw enrollmentError('E_ENROLLMENT_FILE', '无法检查设备初始化文件，请重试。'); }
  if (!exists) {
    await ensureBootstrapKeys(privatePath, publicPath);
    return { imported: false };
  }

  const envelopeBytes = await boundedFile(envelopePath, 4096);
  let envelope: Envelope;
  try { envelope = JSON.parse(new util.TextDecoder('utf-8').decodeToString(envelopeBytes)) as Envelope; }
  catch { throw enrollmentError('E_ENROLLMENT_FORMAT', '初始化信封格式无效，请在开发机重新生成。'); }
  if (!envelope || envelope.version !== 1 || !/^[0-9a-f]{64}$/.test(envelope.keyId) ||
      typeof envelope.ciphertext !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.ciphertext)) {
    throw enrollmentError('E_ENROLLMENT_FORMAT', '初始化信封格式无效，请在开发机重新生成。');
  }
  const publicBytes = await boundedFile(publicPath, 2048);
  try {
    const md = cryptoFramework.createMd('SHA256');
    await md.update({ data: publicBytes });
    const digest = (await md.digest()).data;
    let hex = '';
    for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
    if (hex !== envelope.keyId) throw new Error('E_KEY_ID');
  } catch {
    throw enrollmentError('E_ENROLLMENT_KEY_ID', '设备公钥与初始化信封不匹配，请在开发机重新生成。');
  }

  let ciphertext: Uint8Array;
  try { ciphertext = new util.Base64Helper().decodeSync(envelope.ciphertext); }
  catch { throw enrollmentError('E_ENROLLMENT_FORMAT', '初始化密文格式无效，请在开发机重新生成。'); }
  if (ciphertext.length !== 384) throw enrollmentError('E_ENROLLMENT_FORMAT', '初始化密文长度无效，请在开发机重新生成。');
  const privateBytes = await boundedFile(privatePath, 8192);
  let plaintext: Uint8Array;
  try {
    const generator = cryptoFramework.createAsyKeyGenerator('RSA3072');
    const keyPair = await generator.convertKey(null, { data: privateBytes });
    const cipher = cryptoFramework.createCipher('RSA3072|PKCS1_OAEP|SHA256|MGF1_SHA256');
    await cipher.init(cryptoFramework.CryptoMode.DECRYPT_MODE, keyPair.priKey, null);
    plaintext = (await cipher.doFinal({ data: ciphertext })).data;
  } catch {
    throw enrollmentError('E_ENROLLMENT_DECRYPT', '设备无法解密初始化凭证，请在开发机重新生成。');
  } finally {
    privateBytes.fill(0);
    ciphertext.fill(0);
  }
  let credential: CourierCredential;
  try {
    credential = JSON.parse(new util.TextDecoder('utf-8').decodeToString(plaintext)) as CourierCredential;
  } catch {
    throw enrollmentError('E_ENROLLMENT_CREDENTIAL', '解密后的设备凭证格式无效，请重新初始化。');
  } finally {
    plaintext.fill(0);
  }
  if (!validCredential(credential)) throw enrollmentError('E_ENROLLMENT_CREDENTIAL', '设备凭证身份不完整，请重新初始化。');
  const canonical: CourierCredential = { version: 2, credentialId: credential.credentialId,
    token: credential.token, ownerId: credential.ownerId, deviceId: credential.deviceId, role: 'courier' };
  try {
    await pref.put('courierCredential', JSON.stringify(canonical));
    await pref.flush();
  } catch {
    throw enrollmentError('E_ENROLLMENT_SAVE', '设备凭证保存失败，请检查本机空间后重试。');
  }
  await cleanup(paths);
  return { credential: canonical, imported: true };
}

let enrollmentOperation: Promise<EnrollmentResult> | undefined;

export async function loadBootstrapCredential(context: common.UIAbilityContext,
                                              pref: preferences.Preferences): Promise<EnrollmentResult> {
  if (enrollmentOperation) return enrollmentOperation;
  const pending = loadEnrollment(context, pref);
  enrollmentOperation = pending;
  try {
    return await pending;
  } finally {
    enrollmentOperation = undefined;
  }
}

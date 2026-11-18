export interface EnrollmentCredential { clientDeviceId?: string; version: number; credentialId: string; token: string; ownerId: string; deviceId: string; role: string; }
export interface RelayClaimPayload { version: number; nodeId: string; requestId: string; fingerprint: string; credential: EnrollmentCredential; }

export function validRelayClaim(value: RelayClaimPayload, nodeId: string, requestId: string, fingerprint: string): boolean {
  const id=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  const credential=value?.credential;
  return !!value && value.version===1 && value.nodeId===nodeId && value.requestId===requestId &&
    value.fingerprint===fingerprint && !!credential && credential.version===2 && credential.role==='courier' &&
    id.test(credential.credentialId || '') && id.test(credential.ownerId || '') && id.test(credential.deviceId || '') &&
    (credential.clientDeviceId===undefined || id.test(credential.clientDeviceId)) &&
    typeof credential.token==='string' && credential.token.length>=16 && credential.token.length<=1024;
}

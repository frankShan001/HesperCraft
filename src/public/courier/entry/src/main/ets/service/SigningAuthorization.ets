import { socket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { parseSigningRequest, SigningCallback, SigningLifetime } from '../model/SigningAuthorization';

export class SigningAuthorizationBridge {
  private server: socket.TCPSocketServer | undefined;
  private connections: socket.TCPSocketConnection[] = [];
  private code: string = '';
  private timer: number = -1;
  private forwarding: boolean = false;
  private active: boolean = false;
  private lifetime: SigningLifetime = new SigningLifetime();

  async start(port: number, code: string, expiresAt: number,
    forward: (value: SigningCallback) => Promise<void>, ended: (code: string) => void): Promise<void> {
    await this.close();
    this.code = code; this.active = true;
    const generation = this.lifetime.open(expiresAt);
    const server = socket.constructTCPSocketServerInstance(); this.server = server;
    try {
      await server.listen({ address: '127.0.0.1', family: 1, port: port });
      const address = await server.getLocalAddress();
      if (!this.active || !this.lifetime.valid(generation) || this.server !== server) { try { await server.close(); } catch {} throw new Error('E_SIGNING_LISTEN'); }
      if (address.address !== '127.0.0.1' || address.port !== port) throw new Error('E_SIGNING_LISTEN');
      server.on('connect', (client: socket.TCPSocketConnection) => {
        if (!this.active || this.connections.length >= 4) { void client.close(); return; }
        this.connections.push(client);
        let raw = ''; let processing = false;
        const timeout = setTimeout(() => { void this.closeClient(client); }, 5000);
        client.on('close', () => { clearTimeout(timeout); this.connections = this.connections.filter((c: socket.TCPSocketConnection) => c !== client); });
        client.on('message', (message: socket.SocketMessageInfo) => {
          if (processing || !this.active) return;
          if (!this.lifetime.valid(generation)) { processing = true; void this.close().then(() => ended('E_SIGNING_EXPIRED')); return; }
          try {
            const bytes = new Uint8Array(message.message);
            if (bytes.length + raw.length > 12288) throw new Error('E_SIGNING_CALLBACK');
            for (let i = 0; i < bytes.length; i++) { if (bytes[i] > 127) throw new Error('E_SIGNING_CALLBACK'); raw += String.fromCharCode(bytes[i]); }
            const value = parseSigningRequest(raw, port, this.code);
            if (!value) return;
            processing = true; raw = ''; clearTimeout(timeout);
            if (this.forwarding) { void this.respond(client, false); return; }
            this.forwarding = true;
            void forward(value).then(async () => {
              const quit = !!value.quit;
              value.tempToken = ''; value.code = '';
              if (!this.active || !this.lifetime.valid(generation) || this.server !== server) return;
              await this.respond(client, true);
              await this.close(); ended(quit ? 'E_SIGNING_CANCELLED' : 'E_SIGNING_SUBMITTED');
            }).catch(async () => {
              value.tempToken = ''; value.code = '';
              if (!this.active || !this.lifetime.valid(generation) || this.server !== server) return;
              await this.respond(client, false); await this.close(); ended('E_SIGNING_FORWARD');
            });
          } catch { raw = ''; processing = true; clearTimeout(timeout); void this.respond(client, false); }
        });
      });
      this.timer = setTimeout(() => { void this.close().then(() => ended('E_SIGNING_EXPIRED')); }, Math.max(1, expiresAt - Date.now()));
    } catch { try { await server.close(); } catch {} await this.close(); throw new Error('E_SIGNING_LISTEN'); }
  }
  private async respond(client: socket.TCPSocketConnection, success: boolean): Promise<void> {
    const body = success ? '<!doctype html><meta charset="utf-8"><p>授权结果已发送，请返回长庚开物检查状态。</p>' :
      '<!doctype html><meta charset="utf-8"><p>请求无效，请返回长庚开物检查状态。</p>';
    const length = new util.TextEncoder().encodeInto(body).length;
    const text = (success ? 'HTTP/1.1 200 OK' : 'HTTP/1.1 400 Bad Request') +
      '\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store' +
      "\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'" +
      '\r\nContent-Length: ' + length + '\r\nConnection: close\r\n\r\n' + body;
    try { await client.send({ data: text }); } catch {}
    await this.closeClient(client);
  }
  private async closeClient(client: socket.TCPSocketConnection): Promise<void> {
    this.connections = this.connections.filter((c: socket.TCPSocketConnection) => c !== client);
    try { await client.close(); } catch {}
  }
  async close(): Promise<void> {
    this.active = false; this.lifetime.close(); this.code = ''; this.forwarding = false;
    if (this.timer >= 0) clearTimeout(this.timer); this.timer = -1;
    const clients = this.connections; this.connections = [];
    for (const client of clients) { try { await client.close(); } catch {} }
    const server = this.server; this.server = undefined;
    if (server) { try { await server.close(); } catch {} }
  }
}

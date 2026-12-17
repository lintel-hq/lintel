// Minimal configurable SMTP email transport for password recovery (BE-L8).
// Uses Node built-in net/tls so no third-party mail dependency is added.
// Enforces TLS (implicit TLS or STARTTLS) with certificate validation by default,
// strict header/address sanitization, and bounded connection + total delivery timeouts.
// Raw reset tokens, credentials and recipient addresses are never logged or echoed in errors.
import net from 'node:net';
import tls from 'node:tls';

export interface PasswordResetEmail {
  to: string;
  resetUrl: string;
  expiresAt: string;
}

export interface Mailer {
  readonly configured: boolean;
  sendPasswordReset(message: PasswordResetEmail): Promise<void>;
}

export interface MailConfig {
  smtpHost: string | null;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string | null;
  smtpPass: string | null;
  mailFrom: string | null;
  resetPath: string;
  /** Enforce TLS (implicit TLS or STARTTLS) with certificate validation. Defaults to true. */
  requireTls?: boolean;
  /** Hard total timeout in milliseconds for connect + SMTP dialogue. Defaults to 10,000 ms. */
  timeoutMs?: number;
}

export class MailDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailDeliveryError';
  }
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function assertSafeAddress(addr: string): string {
  const clean = addr.trim();
  if (!clean || /[\r\n<>]/.test(clean) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    throw new MailDeliveryError('Invalid email address');
  }
  return clean;
}

function assertSafeHost(host: string): string {
  const clean = host.trim();
  if (!clean || /[\r\n\s]/.test(clean)) {
    throw new MailDeliveryError('Invalid SMTP host');
  }
  return clean;
}

function assertSafeUrl(url: string): string {
  if (!url || /[\r\n]/.test(url)) {
    throw new MailDeliveryError('Invalid reset URL');
  }
  return url;
}

class SmtpClient {
  private buffer = '';
  private socket: net.Socket | tls.TLSSocket;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
  }

  private readResponse(): Promise<{ code: number; text: string }> {
    return new Promise((resolve, reject) => {
      const onData = (chunk: Buffer) => {
        this.buffer += chunk.toString('utf8');
        const lines = this.buffer.split('\r\n');
        this.buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (/^\d{3} /.test(line)) {
            cleanup();
            resolve({ code: Number(line.slice(0, 3)), text: line });
            return;
          }
        }
      };
      const onError = () => { cleanup(); reject(new MailDeliveryError('SMTP transport I/O error')); };
      const onClose = () => { cleanup(); reject(new MailDeliveryError('SMTP connection closed unexpectedly')); };
      const onTimeout = () => { cleanup(); reject(new MailDeliveryError('SMTP operation timed out')); };
      const cleanup = () => {
        this.socket.off('data', onData);
        this.socket.off('error', onError);
        this.socket.off('close', onClose);
        this.socket.off('timeout', onTimeout);
      };
      this.socket.on('data', onData);
      this.socket.once('error', onError);
      this.socket.once('close', onClose);
      this.socket.once('timeout', onTimeout);
    });
  }

  async expect(expectedCodes: number[]): Promise<{ code: number; text: string }> {
    const res = await this.readResponse();
    if (!expectedCodes.includes(res.code)) {
      throw new MailDeliveryError(`Unexpected SMTP status ${res.code}`);
    }
    return res;
  }

  async command(line: string, expectedCodes: number[]): Promise<{ code: number; text: string }> {
    if (/[\r\n]/.test(line)) {
      throw new MailDeliveryError('Invalid SMTP command');
    }
    const pending = this.expect(expectedCodes);
    this.socket.write(`${line}\r\n`);
    return pending;
  }

  upgradeTls(host: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const upgraded = tls.connect(
        { socket: this.socket, servername: host, rejectUnauthorized: true },
        () => {
          upgraded.setTimeout(timeoutMs);
          this.socket = upgraded;
          this.buffer = '';
          resolve();
        },
      );
      upgraded.once('error', () => reject(new MailDeliveryError('SMTP TLS upgrade or certificate validation failed')));
    });
  }

  writeRaw(data: string): Promise<{ code: number; text: string }> {
    const pending = this.expect([250]);
    this.socket.write(data);
    return pending;
  }

  close(): void {
    try { this.socket.end(); } catch { /* ignore */ }
    try { this.socket.destroy(); } catch { /* ignore */ }
  }
}

async function sendViaSmtp(cfg: MailConfig, msg: PasswordResetEmail): Promise<void> {
  if (!cfg.smtpHost || !cfg.mailFrom) {
    throw new MailDeliveryError('SMTP transport is not configured');
  }
  const host = assertSafeHost(cfg.smtpHost);
  const port = cfg.smtpPort;
  const from = assertSafeAddress(cfg.mailFrom);
  const to = assertSafeAddress(msg.to);
  const resetUrl = assertSafeUrl(msg.resetUrl);
  const requireTls = cfg.requireTls ?? true;
  const timeoutMs = cfg.timeoutMs ?? 10_000;

  const state: { client: SmtpClient | null } = { client: null };
  let timer: ReturnType<typeof setTimeout> | null = null;

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      state.client?.close();
      reject(new MailDeliveryError('SMTP delivery deadline exceeded'));
    }, timeoutMs);
  });

  const run = async (): Promise<void> => {
    const socket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
      const onError = () => reject(new MailDeliveryError('SMTP connection or TLS handshake failed'));
      const onTimeout = () => { s.destroy(); reject(new MailDeliveryError('SMTP connection timed out')); };
      const s = cfg.smtpSecure
        ? tls.connect({ host, port, servername: host, rejectUnauthorized: true }, () => {
            s.off('error', onError);
            s.off('timeout', onTimeout);
            resolve(s);
          })
        : net.connect({ host, port }, () => {
            s.off('error', onError);
            s.off('timeout', onTimeout);
            resolve(s);
          });
      s.setTimeout(timeoutMs);
      s.once('error', onError);
      s.once('timeout', onTimeout);
    });

    const client = new SmtpClient(socket);
    state.client = client;
    let tlsActive = cfg.smtpSecure;

    await client.expect([220]);
    await client.command('EHLO lintel.local', [250]);
    if (!tlsActive && requireTls) {
      await client.command('STARTTLS', [220]);
      await client.upgradeTls(host, timeoutMs);
      tlsActive = true;
      await client.command('EHLO lintel.local', [250]);
    }
    if (cfg.smtpUser && cfg.smtpPass) {
      if (requireTls && !tlsActive) {
        throw new MailDeliveryError('Refusing SMTP authentication without active TLS');
      }
      const auth = Buffer.from(`\u0000${cfg.smtpUser}\u0000${cfg.smtpPass}`, 'utf8').toString('base64');
      await client.command(`AUTH PLAIN ${auth}`, [235]);
    }
    await client.command(`MAIL FROM:<${from}>`, [250]);
    await client.command(`RCPT TO:<${to}>`, [250, 251]);
    await client.command('DATA', [354]);

    const bodyLines = [
      `From: ${sanitizeHeaderValue(from)}`,
      `To: ${sanitizeHeaderValue(to)}`,
      'Subject: Lintel Password Reset Instructions',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'We received a request to reset your Lintel account password.',
      '',
      `Reset link: ${resetUrl}`,
      `This link expires at: ${sanitizeHeaderValue(msg.expiresAt)} (15 minutes).`,
      '',
      'If you did not request a password reset, you can safely ignore this email.',
      'Your existing password and active sessions remain unchanged until the reset is completed.',
    ];
    // RFC 5321 dot-stuffing for lines beginning with '.'
    const payload = bodyLines.map(l => (l.startsWith('.') ? `.${l}` : l)).join('\r\n') + '\r\n.\r\n';
    await client.writeRaw(payload);
    await client.command('QUIT', [221]).catch(() => {});
  };

  try {
    await Promise.race([run(), deadline]);
  } finally {
    if (timer) clearTimeout(timer);
    state.client?.close();
  }
}

export function createMailer(config?: MailConfig | null): Mailer {
  if (!config?.smtpHost || !config.mailFrom) {
    return {
      configured: false,
      async sendPasswordReset(): Promise<void> {
        throw new MailDeliveryError('Email transport is not configured (set SMTP_HOST and MAIL_FROM).');
      },
    };
  }
  return {
    configured: true,
    sendPasswordReset: message => sendViaSmtp(config, message),
  };
}

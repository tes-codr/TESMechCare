// Types for the two `qrcode` 1.5 functions MachineCare uses (M2-9). Declared here because only
// `qrcode` itself is an approved dependency (Q-M2-8), not `@types/qrcode`.
declare module 'qrcode' {
  export type ErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';

  export interface QRCodeOptions {
    errorCorrectionLevel?: ErrorCorrectionLevel;
    margin?: number;
    type?: 'svg';
  }

  export interface QRCode {
    version: number;
    modules: { size: number; data: Uint8Array };
  }

  /** The symbol: its version and its modules, row by row (1 = dark). */
  export function create(text: string, options?: QRCodeOptions): QRCode;

  /** The symbol drawn as an SVG document. */
  export function toString(text: string, options: QRCodeOptions & { type: 'svg' }): Promise<string>;
}

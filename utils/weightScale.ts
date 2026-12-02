import { Platform } from 'react-native';

export interface ScaleReading {
  grams: number;
  stable: boolean;
  rawLine?: string;
}

export interface ScaleConnection {
  type: 'usb' | 'bluetooth';
  label: string;
  disconnect: () => Promise<void>;
}

/**
 * Parses common commercial retail weighing scale ASCII stream outputs:
 * - "ST,GS,+001.450kg" -> { grams: 1450, stable: true }
 * - "US,NT, 0.850 kg" -> { grams: 850, stable: false }
 * - "1450 g", "WT: 1250g", "3.20 lb"
 */
export function parseScaleWeightGrams(
  rawLine: string
): { grams: number; stable: boolean } | null {
  const clean = String(rawLine || '').trim();
  if (!clean) return null;

  const upper = clean.toUpperCase();
  const isUnstable =
    upper.includes('US') ||
    upper.includes('UNSTABLE') ||
    upper.includes('MOTION');
  const stable = !isUnstable;

  const match = clean.match(/([+-]?\s*\d+(?:\.\d+)?)\s*(kg|g|grams?|lbs?|lb)?/i);
  if (!match) return null;

  const value = parseFloat(match[1].replace(/\s+/g, ''));
  if (!Number.isFinite(value) || value < 0) return null;

  const unit = (match[2] || '').toLowerCase();
  let grams: number;
  if (unit === 'kg') {
    grams = Math.round(value * 1000);
  } else if (unit === 'lb' || unit === 'lbs') {
    grams = Math.round(value * 453.592);
  } else if (unit === 'g' || unit === 'gram' || unit === 'grams') {
    grams = Math.round(value);
  } else if (match[1].includes('.') && value < 50) {
    // Most POS scales without explicit unit output kg with decimal places (e.g. "001.450")
    grams = Math.round(value * 1000);
  } else {
    grams = Math.round(value);
  }

  return { grams, stable };
}

export function isUsbScaleSupported(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    'serial' in navigator
  );
}

export function isBluetoothScaleSupported(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    'bluetooth' in navigator
  );
}

export async function connectUsbSerialScale(
  onReading: (reading: ScaleReading) => void,
  onDisconnect: (reason?: string) => void
): Promise<
  { ok: true; connection: ScaleConnection } | { ok: false; error: string }
> {
  if (!isUsbScaleSupported()) {
    return {
      ok: false,
      error:
        'USB Serial scales require Chrome or Edge on desktop/Android. Enter weight manually below.',
    };
  }

  try {
    const serialApi = (navigator as any).serial;
    const port = await serialApi.requestPort();
    await port.open({ baudRate: 9600 });

    let cancelled = false;
    let activeReader: ReadableStreamDefaultReader<any> | null = null;
    let pipePromise: Promise<void> | null = null;

    const readLoop = async () => {
      let buffer = '';
      try {
        if (typeof TextDecoderStream !== 'undefined' && port.readable) {
          const textDecoder = new TextDecoderStream();
          pipePromise = port.readable
            .pipeTo(textDecoder.writable)
            .catch(() => {});
          const reader = textDecoder.readable.getReader();
          activeReader = reader;

          while (!cancelled) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              buffer += value;
              const lines = buffer.split(/\r\n|\n|\r/);
              buffer = lines.pop() || '';
              for (const line of lines) {
                const parsed = parseScaleWeightGrams(line);
                if (parsed) {
                  onReading({ ...parsed, rawLine: line });
                }
              }
            }
          }
        } else if (port.readable) {
          const decoder = new TextDecoder();
          const reader = port.readable.getReader();
          activeReader = reader;

          while (!cancelled) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split(/\r\n|\n|\r/);
              buffer = lines.pop() || '';
              for (const line of lines) {
                const parsed = parseScaleWeightGrams(line);
                if (parsed) {
                  onReading({ ...parsed, rawLine: line });
                }
              }
            }
          }
        }
      } catch {
        if (!cancelled) {
          onDisconnect('USB scale connection lost.');
        }
      }
    };

    readLoop();

    const disconnect = async () => {
      cancelled = true;
      try {
        await activeReader?.cancel();
      } catch {}
      try {
        if (pipePromise) await pipePromise;
      } catch {}
      try {
        await port.close();
      } catch {}
      onDisconnect();
    };

    return {
      ok: true,
      connection: {
        type: 'usb',
        label: 'USB Serial Scale',
        disconnect,
      },
    };
  } catch (err: any) {
    if (err?.name === 'NotFoundError') {
      return {
        ok: false,
        error: 'No USB scale selected.',
      };
    }
    return {
      ok: false,
      error:
        err?.message ||
        'Could not connect to USB scale. Check cable and enter weight manually.',
    };
  }
}

export async function connectBluetoothScale(
  onReading: (reading: ScaleReading) => void,
  onDisconnect: (reason?: string) => void
): Promise<
  { ok: true; connection: ScaleConnection } | { ok: false; error: string }
> {
  if (!isBluetoothScaleSupported()) {
    return {
      ok: false,
      error:
        'Bluetooth scales require Chrome or Edge with Bluetooth enabled. Enter weight manually below.',
    };
  }

  try {
    const btApi = (navigator as any).bluetooth;
    const device = await btApi.requestDevice({
      filters: [{ services: ['weight_scale'] }, { services: [0x181d] }],
      optionalServices: ['weight_scale', 0x181d],
    });

    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(0x181d);
    const characteristic = await service.getCharacteristic(0x2a9d);

    const handleValueChanged = (event: any) => {
      const value: DataView | undefined = event?.target?.value;
      if (!value || value.byteLength < 3) return;
      const flags = value.getUint8(0);
      const isImperial = (flags & 0x01) !== 0;
      const rawWeight = value.getUint16(1, true);
      const grams = isImperial
        ? Math.round(rawWeight * 0.01 * 453.592)
        : Math.round(rawWeight * 5);
      onReading({ grams, stable: true });
    };

    characteristic.addEventListener(
      'characteristicvaluechanged',
      handleValueChanged
    );
    await characteristic.startNotifications();

    let manuallyDisconnected = false;
    const handleGattDisconnected = () => {
      if (!manuallyDisconnected) {
        onDisconnect('Bluetooth scale disconnected.');
      }
    };
    device.addEventListener('gattserverdisconnected', handleGattDisconnected);

    const disconnect = async () => {
      manuallyDisconnected = true;
      try {
        characteristic.removeEventListener(
          'characteristicvaluechanged',
          handleValueChanged
        );
        await characteristic.stopNotifications();
      } catch {}
      try {
        device.removeEventListener(
          'gattserverdisconnected',
          handleGattDisconnected
        );
      } catch {}
      try {
        if (device.gatt?.connected) {
          device.gatt.disconnect();
        }
      } catch {}
      onDisconnect();
    };

    return {
      ok: true,
      connection: {
        type: 'bluetooth',
        label: device.name ? `BLE: ${device.name}` : 'Bluetooth Scale',
        disconnect,
      },
    };
  } catch (err: any) {
    if (err?.name === 'NotFoundError') {
      return {
        ok: false,
        error: 'No Bluetooth scale selected.',
      };
    }
    return {
      ok: false,
      error:
        err?.message ||
        'Could not pair Bluetooth scale. Enter weight manually below.',
    };
  }
}

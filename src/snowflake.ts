const DISCORD_EPOCH_MS = 1420070400000n;
const TIMESTAMP_SHIFT = 22n;
const SEQUENCE_MASK = (1n << TIMESTAMP_SHIFT) - 1n;

export function isSnowflake(value: string): boolean {
  return /^\d{16,20}$/.test(value);
}

export function snowflakeToDate(id: string): Date | null {
  if (!isSnowflake(id)) {
    return null;
  }

  try {
    const timestampMs = (BigInt(id) >> TIMESTAMP_SHIFT) + DISCORD_EPOCH_MS;
    return new Date(Number(timestampMs));
  } catch {
    return null;
  }
}

export function snowflakeToIso(id: string): string | undefined {
  const date = snowflakeToDate(id);
  return date ? date.toISOString() : undefined;
}

export function timestampToSnowflake(timestamp: string, boundary: "min" | "max"): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.valueOf())) {
    throw new Error(`Invalid ISO timestamp: ${timestamp}`);
  }

  const discordMs = BigInt(date.getTime()) - DISCORD_EPOCH_MS;
  if (discordMs < 0n) {
    throw new Error("Timestamp is before the Discord epoch.");
  }

  const base = discordMs << TIMESTAMP_SHIFT;
  return (boundary === "max" ? base + SEQUENCE_MASK : base).toString();
}

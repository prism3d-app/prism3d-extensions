export const fields = ["columns", "rows", "heightUnits", "wallMm", "dividers", "lip", "magnets"] as const;
export type Field = (typeof fields)[number];
type Scalars = Record<Field, number>;
type Identity = { id: string; requestSha256: string };
export type Request = Identity & { wasm: Uint8Array<ArrayBuffer>; scalars: Scalars };
export type Response = Identity & {
  result: [{ outputId: "bin"; parameters: Scalars }] | { invalidCombination: Field[] };
};

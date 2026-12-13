/** Sokuji's Emscripten build of Mecari (scripts/mecari-wasm/build.sh); the module's shape is engine.ts's MecariModule. */
declare const createSokujiMecari: (overrides?: Record<string, unknown>) => Promise<unknown>;
export default createSokujiMecari;

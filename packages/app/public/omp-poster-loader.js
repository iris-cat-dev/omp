import initPoster, { create_stencil } from "./poster-DKlr3gMi.js";

// Concurrent route mounts must share the same WASM instance and its stencil handles.
let initialization;

globalThis.__OMP_POSTER_MODULE__ = {
  init() {
    initialization ??= initPoster({ module_or_path: "/poster_bg-DAFj3nST.wasm" }).catch((error) => {
      initialization = undefined;
      throw error;
    });
    return initialization;
  },
  createStencil: create_stencil,
};

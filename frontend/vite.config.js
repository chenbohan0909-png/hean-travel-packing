import vue from "@vitejs/plugin-vue";
import { unifiedPreview } from "./preview-server.mjs";
export default {
  plugins: [vue(), unifiedPreview()],
  optimizeDeps: { include: ["qrcode"] },
  server: {
    proxy: { "/v1": process.env.API_TARGET || "http://127.0.0.1:3000" },
  },
};

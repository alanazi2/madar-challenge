import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// يبني الواجهة إلى client/dist (الصورة تنسخها إلى public/ ويقدّمها خادم Node)
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { port: 5173, proxy: { "/api": "http://localhost:8080" } },
});

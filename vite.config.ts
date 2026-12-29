import react from '@vitejs/plugin-react-swc'
import { defineConfig } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          r3f: ['@react-three/fiber', '@react-three/drei', 'leva'],
          three: ['three', 'three-stdlib']
        }
      }
    }
  },
  plugins: [react(), tsconfigPaths()],
  server: { host: '0.0.0.0' }
})

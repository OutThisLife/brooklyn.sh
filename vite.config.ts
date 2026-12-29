import react from '@vitejs/plugin-react-swc'
import typegpu from 'unplugin-typegpu/vite'
import { defineConfig } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  plugins: [typegpu({}), react(), tsconfigPaths()],
  server: { host: '0.0.0.0' }
})

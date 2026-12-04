import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { defineConfig } from 'vite'
import viteReact from '@vitejs/plugin-react'
import { nitro } from 'nitro/vite'

// Nitro picks the Vercel output format automatically when it builds on Vercel.
export default defineConfig({
  server: { port: 3000 },
  resolve: { tsconfigPaths: true },
  plugins: [
    tanstackStart({
      srcDirectory: 'src',
      // The browser gets pages only: no database, adapters or domain services (ARCHITECTURE §1).
      importProtection: {
        client: {
          files: ['**/src/server/**', '**/src/db/**', '**/src/adapters/**', '**/src/mock-hrmis/**'],
          specifiers: [/^drizzle-orm(\/.*)?$/, /^@neondatabase\/serverless(\/.*)?$/],
        },
      },
    }),
    viteReact(),
    nitro(),
  ],
})

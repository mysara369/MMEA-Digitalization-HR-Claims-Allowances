import { createServerFn } from '@tanstack/react-start'
import { getHealth } from '~/server/health'

/** Page-side entry to the health service. Runs on the server only. */
export const fetchHealth = createServerFn({ method: 'GET' }).handler(() => getHealth())

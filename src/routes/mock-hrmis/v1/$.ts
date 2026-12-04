import { createFileRoute } from '@tanstack/react-router'
import { mockHrmisConfig } from '~/mock-hrmis/config'
import { handleMockHrmisRequest } from '~/mock-hrmis/handler'

// Mock HRMIS API (ARCHITECTURE §2.2, §4). Internal: only the personnel adapter
// calls it. Every method goes to the same handler, which answers GET and
// refuses the rest with 405, because HRMIS is read-only to eHARMONY.
const handle = ({ request }: { request: Request }) => handleMockHrmisRequest(request, mockHrmisConfig())

export const Route = createFileRoute('/mock-hrmis/v1/$')({
  server: {
    handlers: { GET: handle, POST: handle, PUT: handle, PATCH: handle, DELETE: handle },
  },
})

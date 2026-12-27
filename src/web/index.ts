/**
 * Entry point for the web layer. Route modules register themselves on import,
 * so they live here rather than in http.ts (which they import from). Later
 * tasks add their route module below.
 */
import './http.js'
import './chat-routes.js'
import './project-import-routes.js'
import './project-goal-routes.js'
import './file-routes.js'
import './source-routes.js'
import './project-file-routes.js'
import './status-routes.js'
import './usage-routes.js'
import './export-routes.js'
import './dictation-routes.js'
import './voice-chat-routes.js'
import './proactive-routes.js'
import './general-routes.js'
import './ai-signature-routes.js'
import './tips-routes.js'
import './holiday-routes.js'

export { handleWebRequest, webPathFor } from './http.js'

/** True in the browser build (`npm run build:web`), false in the installed apps.
 *  A build-time constant, so each build drops the other's code. */
export const web = import.meta.env.MODE === 'web'

// CLI for producing a private bundle. Keep stdout machine-readable so scripts can
// pass the returned file to server.mjs and publish.mjs.
import {prepareBundle} from './map-bundle.mjs'
import {site} from './site.mjs'
const trial=!site&&process.argv.includes('--story-trial')
const classic=trial&&process.argv.includes('--classic-search')
console.log(JSON.stringify(prepareBundle({trial,classic})))

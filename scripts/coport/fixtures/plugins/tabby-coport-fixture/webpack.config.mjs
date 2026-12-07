import { fileURLToPath } from 'node:url'
import config from '../../../../../webpack.plugin.config.mjs'

export default config({
    name: 'coport-fixture',
    dirname: fileURLToPath(new URL('.', import.meta.url)),
})

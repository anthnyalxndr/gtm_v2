import { startFixtureSite } from './server'

// The one place a fixed port is wanted: a person opening the fixture site in a browser.
const site = await startFixtureSite(
  process.env.GTM_ID ?? 'GTM-WNX8FFXW',
  Number(process.env.PORT ?? 4174),
)
console.log(`fixture site on ${site.baseUrl}`)

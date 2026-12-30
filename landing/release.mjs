export function configure(html, release) {
  if (release === null) return html
  const {version, url, checksum, verifiedPublicNativeV2} = release
  if (release.draft || release.prerelease || verifiedPublicNativeV2 !== true || typeof version !== 'string' ||
      !/^2\.\d+\.\d+$/.test(version)) throw Error('Expected verified Native V2 stable version')

  const base = 'https://github.com/SYTE001/Gmusic/releases/download/v' + version + '/'
  const prefix = base + 'GMusic-' + version + '-x64'
  const msi = url === prefix + '.msi'
  if (!msi && url !== prefix + '-setup.exe') throw Error('Invalid installer URL')
  if (checksum !== undefined && checksum !== base + 'SHA256SUMS.txt') throw Error('Invalid checksum URL')

  return html.replace('href="#availability"', 'href="' + url + '"')
    .replace('href="#showcase"', 'href="' + url + '"')
    .replace('Release status', msi ? 'Download MSI' : 'Download')
    .replace('See GMusic in action', 'Download for Windows' + (msi ? ' (MSI)' : ''))
    .replace(/<aside[\s\S]*?<\/aside>/, '')
    .replace('</footer>', (checksum ? '<a href="' + checksum + '">SHA-256</a>' : '') + '</footer>')
}

/**
 * Image links that are web PAGES, not pictures (live 2026-12-17, Dota 2 offer 78914396: the image was a reddit post link;
 * GameBoost created the offer but refused to list it: "At least one gallery image is required before listing").
 * Pure: used by the review checks and the default-image check. A real picture link usually ends in .jpg/.png/.webp
 * or comes from an image server (i.imgur.com, i.postimg.cc, sfunpay.com...).
 */
const PAGE_HOSTS = /(^|\.)(reddit\.com|redd\.it|youtube\.com|youtu\.be|drive\.google\.com|docs\.google\.com|prnt\.sc|prntscr\.com|steamcommunity\.com|dotabuff\.com|tracker\.gg|funpay\.com|gameboost\.com|eldorado\.gg|discord\.com|t\.me|instagram\.com|facebook\.com|twitter\.com|x\.com|tiktok\.com|play\.google\.com|apps\.apple\.com|store\.steampowered\.com|store\.epicgames\.com|wikipedia\.org|fandom\.com)$/i
/** Album / viewer pages of image sites (the picture itself lives on i.<host>). */
const VIEWER_HOSTS = /^(www\.)?(imgur\.com|postimg\.cc|postimages\.org|ibb\.co|gyazo\.com|imgbb\.com|lightshot\.com)$/i
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|avif|bmp)$/i
const IMAGE_SERVERS = /(^|\.)(sfunpay\.com|i\.imgur\.com|i\.postimg\.cc|i\.ibb\.co|i\.gyazo\.com|i\.redd\.it|googleusercontent\.com|cdn\.discordapp\.com|media\.discordapp\.net|gameboost\.com|cloudfront\.net)$/i

/** A problem text when the link is surely a page, not a picture; null otherwise. */
export function imagePageProblem(url: string): string | null {
  let u: URL
  try {
    u = new URL(String(url).trim())
  } catch {
    return "not a link"
  }
  const host = u.hostname
  if (IMAGE_EXT.test(u.pathname) || /^i\./i.test(host) || IMAGE_SERVERS.test(host)) return null
  if (PAGE_HOSTS.test(host) || VIEWER_HOSTS.test(host)) return `${host} link is a web page, not a picture: open the picture and copy the IMAGE address (it ends in .jpg/.png)`
  return null
}

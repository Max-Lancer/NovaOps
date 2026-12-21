import { describe, expect, it } from 'vitest'
import nginxConf from '../../docker/nginx.conf?raw'

function stripComments(source: string): string {
  return source.replace(/#.*$/gm, '')
}

function extractBlock(source: string, header: RegExp, label: string): string {
  const match = header.exec(source)
  expect(match, `missing ${label}`).toBeTruthy()
  const openBrace = source.indexOf('{', match!.index)
  expect(openBrace, `missing body for ${label}`).toBeGreaterThanOrEqual(0)

  let depth = 0
  for (let index = openBrace; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) {
        return source.slice(openBrace + 1, index)
      }
    }
  }

  throw new Error(`unclosed ${label}`)
}

function parseSizeToBytes(value: string): number {
  const match = value
    .trim()
    .toLowerCase()
    .match(/^(\d+)([kmg])?$/)
  expect(match, `invalid size ${value}`).toBeTruthy()
  const amount = Number(match![1])
  const unit = match![2]
  if (unit === 'k') return amount * 1024
  if (unit === 'm') return amount * 1024 * 1024
  if (unit === 'g') return amount * 1024 * 1024 * 1024
  return amount
}

const conf = stripComments(nginxConf)
const minUploadBytes = 30 * 1024 * 1024

describe('frontend nginx deploy safeguards', () => {
  it('falls unknown routes back to /index.html', () => {
    const spa = extractBlock(conf, /location\s+\/\s*\{/, 'location /')
    expect(spa).toMatch(/try_files\s+\$uri\s+\$uri\/\s+\/index\.html\s*;/)
  })

  it('serves /index.html with Cache-Control no-store', () => {
    const index = extractBlock(conf, /location\s+=\s+\/index\.html\s*\{/, 'location = /index.html')
    expect(index).toMatch(/add_header\s+Cache-Control\s+"[^"]*no-store[^"]*"\s*;/)
  })

  it('caches hashed /assets with immutable Cache-Control', () => {
    const assets = extractBlock(conf, /location\s+\/assets\/\s*\{/, 'location /assets/')
    expect(assets).toMatch(/expires\s+30d\s*;/)
    expect(assets).toMatch(/add_header\s+Cache-Control\s+"[^"]*immutable[^"]*"\s*;/)
  })

  it('proxies /api and disables response buffering for SSE', () => {
    const api = extractBlock(conf, /location\s+\/api\/\s*\{/, 'location /api/')
    expect(api).toMatch(/proxy_pass\s+http:\/\/backend:8090\s*;/)
    expect(api).toMatch(/proxy_http_version\s+1\.1\s*;/)
    expect(api).toMatch(/proxy_cache\s+off\s*;/)
    expect(api).toMatch(/proxy_buffering\s+off\s*;/)
    expect(api).toMatch(/add_header\s+X-Accel-Buffering\s+no\s*;/)
  })

  it('allows request bodies of at least 30m', () => {
    const match = conf.match(/client_max_body_size\s+([^;]+);/)
    const sizeValue = match?.[1]
    expect(sizeValue, 'missing client_max_body_size').toBeTruthy()
    expect(parseSizeToBytes(sizeValue ?? '')).toBeGreaterThanOrEqual(minUploadBytes)
  })
})

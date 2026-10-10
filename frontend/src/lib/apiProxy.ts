export function buildApiProxyHeaders(headers: Headers, body: Buffer | undefined): Record<string, string | number> {
  return {
    ...(headers.get('content-type') ? { 'content-type': headers.get('content-type')! } : {}),
    ...(headers.get('cookie') ? { cookie: headers.get('cookie')! } : {}),
    ...(headers.get('origin') ? { origin: headers.get('origin')! } : {}),
    ...(body ? { 'content-length': body.byteLength } : {}),
    host: 'localhost'
  };
}

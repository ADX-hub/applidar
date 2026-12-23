/** The parts of Deno the shared function code uses, so its types can be checked together with the tests. */
declare const Deno: {
  env: { get(name: string): string | undefined }
  serve(handler: (req: Request) => Response | Promise<Response>): unknown
}

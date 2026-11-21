// Tipos mínimos para o 'pg' (o projeto não instala @types/pg): só o que os robôs usam.
declare module 'pg' {
  namespace pg {
    interface QueryResult { rows: any[]; rowCount: number | null }
    class Pool {
      constructor(config?: any)
      query(text: string, values?: any[]): Promise<QueryResult>
      connect(): Promise<any>
      on(evento: string, fn: (...a: any[]) => void): this
      end(): Promise<void>
    }
    class Client {
      constructor(config?: any)
      query(text: string, values?: any[]): Promise<QueryResult>
      connect(): Promise<void>
      on(evento: string, fn: (...a: any[]) => void): this
      end(): Promise<void>
    }
  }
  export = pg
}

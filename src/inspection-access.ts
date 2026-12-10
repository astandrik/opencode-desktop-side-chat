import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

const ids = { sessionID: Schema.String, parentID: Schema.String }
const state = Schema.toStandardSchemaV1(Schema.Struct({ enabled: Schema.Boolean }))
export const InspectionAccess = Rpc.define({
  id: "opencode-desktop-side-chat",
  methods: {
    get: { input: Schema.toStandardSchemaV1(Schema.Struct(ids)), output: state },
    set: { input: Schema.toStandardSchemaV1(Schema.Struct({ ...ids, enabled: Schema.Boolean })), output: state },
  },
  events: {},
})

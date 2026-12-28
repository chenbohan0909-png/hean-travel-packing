const id = { type: "string", format: "uuid" },
  str = { type: "string" },
  int = { type: "integer" },
  num = { type: "number" },
  bool = { type: "boolean" },
  ts = { type: "string", format: "date-time" },
  date = { type: "string", format: "date" };
const opt = (x) => ({ ...x, nullable: true }),
  list = (items) => ({ type: "array", items }),
  obj = (properties, required = []) => ({
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
  }),
  ref = (name) => ({ $ref: "#/components/schemas/" + name });
const state = {
  type: "string",
  enum: [
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
    "timed_out",
    "uncertain",
  ],
};
const trip = {
  id,
  owner_id: id,
  created_by: id,
  mode: str,
  city: str,
  place_id: opt(str),
  date_text: opt(str),
  start_date: date,
  end_date: date,
  timezone: str,
  planned_people: opt(int),
  activities: list(str),
  constraints: list(str),
  revision: int,
};
const detail = {
  trip: ref("Trip"),
  members: list(ref("Member")),
  me: ref("Member"),
  joined_people: int,
  can_manage: bool,
};
const preview = {
  preview_id: id,
  base_revision: int,
  compared_revision: int,
  additions: list(ref("Candidate")),
  skipped: list(ref("Candidate")),
  conflicts: list(ref("Candidate")),
};
const weatherFields = {
  weather: obj({
    status: {
      type: "string",
      enum: ["not_requested", "unavailable", "sample", "forecast"],
    },
    source: opt(str),
    detail: opt(str),
  }),
  weather_note: opt(str),
  weather_expires_at: ts,
};
const initial = {
  draft_id: id,
  revision: int,
  mode: str,
  display_name: str,
  preview_id: id,
  expires_at: ts,
  items: list(ref("Candidate")),
  ...weatherFields,
};
const schema = {
  QuantityGap: obj({
    item_id: id,
    name: str,
    unit: str,
    target_qty: num,
    claimed_qty: num,
    gap_qty: num,
    claims: list(obj({ member_id: id, display_name: str, qty: num })),
    title: str,
    reason: str,
  }),
  Member: obj({
    member_id: id,
    user_id: id,
    membership_epoch: int,
    role: str,
    display_name: str,
  }),
  Trip: obj(trip),
  Draft: obj(
    {
      ...weatherFields,
      revision: int,
      draft_id: id,
      trip: obj({ ...trip, days: opt(int) }),
      changes: list(str),
      missing: list(str),
      question: opt(str),
      clarification: str,
      issues: list(str),
    },
    ["draft_id", "trip", "missing", "question"],
  ),
  Progress: obj({
    waiting_members: opt(int),
    personal_total: {
      ...int,
      description: "本人有效份额数，含待确认、共用认领和自带",
    },
    personal_packed: { ...int, description: "本人已装包或已随身份额数" },
    personal_remaining: int,
    personal_last: {
      ...int,
      description: "本人出门前再收的份额数，包含在剩余数内",
    },
    team_total: { ...int, description: "全队有效份额数加仍有缺口的共用行数" },
    team_packed: int,
    team_remaining: {
      ...int,
      description: "全队未完成份额数加仍有缺口的共用行数，不含未加入人数",
    },
    unclaimed_items: { ...int, description: "仍有缺口的共用物品行数" },
    personal_complete: bool,
    team_complete: bool,
  }),
  Portion: obj({
    portion_id: id,
    item_id: id,
    member_id: id,
    membership_epoch: int,
    kind: str,
    qty: opt(num),
    state: opt(str),
    selection_state: str,
    sharing_preference: str,
    profile: opt(obj({ use: str, spec: str, usage_group: str, revision: int })),
  }),
  Item: obj({
    item_id: id,
    name: str,
    reason: {
      ...opt(str),
      description: "生成时的推荐理由，手动新增或无记录时为空",
    },
    scope: str,
    unit: str,
    priority: str,
    audience: str,
    activation_state: str,
    selected_by_me: opt(bool),
    target_qty: num,
    claimed_qty: num,
    gap_qty: num,
    packed_qty: num,
    portions: list(ref("Portion")),
  }),
  Operation: obj({
    operation_id: id,
    module: str,
    status: state,
    input_revision: int,
    deadline_at: ts,
    error_code: opt(str),
    result_ref: opt(
      obj({
        ...initial,
        trip_id: id,
        run_id: id,
        new_suggestion_ids: list(id),
        item_ids: list(id),
        url: str,
        meta: obj({ degraded_tools: list(str), warnings: list(str) }),
      }),
    ),
    degraded_tools: list(str),
    weather_status: opt(str),
    source: opt(str),
    detail: opt(str),
  }),
  Ticket: obj(
    {
      operation_id: id,
      trip_id: id,
      member_id: id,
      display_name: str,
      draft_id: id,
      poll_url: str,
      reused: bool,
    },
    ["operation_id", "poll_url"],
  ),
  Candidate: obj({
    candidate_id: id,
    selected: bool,
    name: str,
    unit: str,
    quantity: num,
    priority: str,
    scope: str,
    reason: str,
  }),
  Suggestion: obj({
    suggestion_id: id,
    is_new: bool,
    needs_profile: bool,
    kind: str,
    status: str,
    valid: bool,
    name: str,
    item_ids: list(id),
    refs: list(obj({ item_id: id, portion_id: id, member_id: opt(id) })),
    member: opt(id),
    reason: str,
    action: str,
    quantity: opt(num),
    unit: opt(str),
  }),
  Proposal: obj({
    proposal_id: id,
    status: str,
    sources: list(
      obj({ portion_id: id, member_id: id, qty: num, name: str, unit: str }),
    ),
    expires_at: ts,
    proposed_name: str,
    target_qty: num,
    unit: str,
    can_vote: bool,
    votes: list(obj({ member_id: id, choice: str, claim_qty: num })),
    result_item_id: opt(id),
  }),
  Error: obj(
    {
      request_id: id,
      revision: int,
      error: obj(
        {
          code: str,
          message: str,
          retryable: bool,
          fields: list(str),
          operation_id: id,
          draft_id: id,
        },
        ["code", "message", "retryable"],
      ),
    },
    ["request_id", "error"],
  ),
};
const session = obj({
  user: obj({ id, display_name: str }),
  session_token: str,
  expires_at: ts,
});
const routes = {
  "post sessions/guest": ["创建独立的 Demo 游客会话", session],
  "post sessions/wechat": ["微信入口登录", session],
  "delete sessions/current": ["注销会话"],
  "post drafts": ["创建草稿", ref("Draft"), 201, true],
  "patch drafts/{id}": ["修改草稿", ref("Draft"), 200, true],
  "post trips": [
    "生成私人清单草稿或确认创建旅行",
    obj({
      trip_id: id,
      member_id: id,
      display_name: str,
      item_ids: list(id),
    }),
    201,
    true,
  ],
  "get trips": [
    "分页恢复旅行",
    obj({
      items: list(
        obj({
          trip_id: id,
          city: str,
          mode: str,
          revision: int,
          member_id: id,
          progress: ref("Progress"),
        }),
      ),
      next_cursor: opt(str),
    }),
  ],
  "post invites/preview": [
    "加入前查看邀请摘要",
    obj(
      {
        city: str,
        start_date: date,
        end_date: date,
        timezone: str,
        planned_people: opt(int),
        joined_people: int,
        expires_at: ts,
        already_joined: bool,
        owner_display_name: str,
        inviter_display_name: opt(str),
      },
      [
        "city",
        "start_date",
        "end_date",
        "timezone",
        "planned_people",
        "joined_people",
        "expires_at",
        "already_joined",
        "owner_display_name",
        "inviter_display_name",
      ],
    ),
  ],
  "patch members/me": [
    "修改本人在这趟旅行的昵称",
    obj({ member_id: id, display_name: str }, ["member_id", "display_name"]),
  ],
  "post invites/join": [
    "确认加入",
    obj({
      trip_id: id,
      member_id: id,
      display_name: str,
      join_state: str,
      membership_epoch: int,
    }),
  ],
  "get operations/{op_id}": ["读取任务", ref("Operation")],
  "post operations/{op_id}/cancel": ["取消任务", ref("Operation")],
  "get trips/{id}": [
    "查看旅行",
    obj({ ...detail, operations: list(ref("Operation")) }),
  ],
  "patch trips/{id}": ["修改行程", obj({ changes: obj(trip) })],
  "get checklist": [
    "同步清单",
    obj({
      ...detail,
      items: list(ref("Item")),
      progress: ref("Progress"),
      quantity_gaps: list(ref("QuantityGap")),
    }),
  ],
  "post changes": [
    "原子修改清单",
    obj({
      changed_items: list(ref("Item")),
      progress: ref("Progress"),
      quantity_gaps: list(ref("QuantityGap")),
    }),
  ],
  "post invites": [
    "创建邀请",
    obj({ invite_id: id, token: str, expires_at: ts, max_uses: opt(int) }),
    201,
  ],
  "delete invites/{invite_id}": ["撤销邀请", obj({ trip_id: id })],
  "post owner-transfer": ["转让管理权", obj({ owner_id: id })],
  "post leave": ["退出旅行", obj({ released_count: int })],
  "post closure-intents": [
    "获取删除确认凭证",
    obj({ confirmation_token: str, expires_at: ts, affected_people: int }),
  ],
  "post dissolve": [
    "确认解散或删除旅行",
    obj({ trip_id: id, status: str, deleted_at: ts }),
  ],
  "post share-proposals": ["提出转共用", ref("Proposal")],
  "get share-proposals": [
    "我的提案",
    obj({ proposals: list(ref("Proposal")) }),
  ],
  "post share-proposals/{pid}/votes": [
    "本人投票",
    obj({ proposal_id: id, status: str, item_id: id, gap_qty: num }),
  ],
  "post generate": [
    "发起清单生成",
    obj({ item_ids: list(id), preview_id: id, operation_id: id, url: str }),
    200,
    true,
  ],
  "get generation-previews/{pid}": ["复核生成预览", obj(preview)],
  "post generation-previews/{pid}/apply": [
    "提交勾选的新增项",
    obj({ item_ids: list(id), revision: int }),
  ],
  "post checks": [
    "发起检查或复用有效结果",
    obj({
      run_id: id,
      reused: bool,
      operation_id: id,
      url: str,
      new_suggestion_ids: list(id),
    }),
    200,
    true,
  ],
  "get checks/{run_id}": [
    "读取检查结果",
    obj({
      run_id: id,
      base_revision: int,
      validated_revision: int,
      stale: bool,
      suggestions: list(ref("Suggestion")),
      pending_suggestions: list(ref("Suggestion")),
      quantity_gaps: list(ref("QuantityGap")),
      meta: obj({
        degraded_tools: list(str),
        weather: obj({ status: str, source: opt(str), detail: opt(str) }),
      }),
    }),
  ],
  "post suggestions/{sid}/decisions": [
    "逐条处理建议",
    obj({
      suggestion_id: id,
      action: str,
      base_revision: int,
      validated_revision: int,
      changes: list(obj({})),
    }),
  ],
};
export function enrich(doc) {
  Object.assign(doc.components.schemas, schema);
  doc.info.description =
    "创建会话后使用 Bearer 令牌。业务写操作必须提供 Idempotency-Key。冲突时刷新并由用户确认，禁止自动重发计费请求。默认限流为每个 IP 每分钟 120 次。";
  const result = (data) => ({
    content: {
      "application/json": {
        schema: obj({ request_id: id, revision: int, data }, [
          "request_id",
          "data",
        ]),
      },
    },
  });
  let count = 0;
  for (const [url, methods] of Object.entries(doc.paths)) {
    for (const [method, spec] of Object.entries(methods)) {
      const path = url.replace(/^\/v1\//, "").replace(/^trips\/\{id\}\//, "");
      const [title, body, status = 200, async] = routes[method + " " + path];
      count++;
      spec.summary = title;
      if (path === "drafts" || path === "drafts/{id}")
        spec.description =
          "行程信息完整后立即查询天气。weather.status 区分资料不足、未获取、样例和预报。weather_note 可直接用于第 02 屏。";
      if (path === "trips" && method === "post") {
        spec.description =
          "第 02 屏传 generate=true，只生成私人草稿。202 后轮询任务，读取 result_ref.items。第 03 屏传同一 draft_id、版本、mode、preview_id 和 selections，可附 additions。只提交选中的候选编号和数量。确认成功才创建正式行程。手动创建可直接提交 additions。";
        const draft_id = "f01c3193-06a7-453d-803b-818ba518fc38";
        spec.requestBody.content["application/json"].examples = {
          preview: {
            value: {
              draft_id,
              expected_revision: 0,
              mode: "group",
              generate: true,
            },
          },
          confirm: {
            value: {
              draft_id,
              expected_revision: 0,
              mode: "group",
              preview_id: "976411d1-d147-448e-b3e9-8c221c9ad406",
              selections: [
                {
                  candidate_id: "9dc3e116-6622-4124-8148-1beb4a187a30",
                  quantity: 2,
                },
              ],
              additions: [
                {
                  name: "眼镜",
                  scope: "personal",
                  quantity: 1,
                  unit: "副",
                  only_me: true,
                },
              ],
            },
          },
        };
      }
      if (path === "checklist" || path === "changes")
        spec.description =
          "quantity_gaps 是当前的全量缺口卡片，按 item_id 定位原行。补齐后移除，撤销后恢复。";
      if (path === "invites/preview")
        spec.description =
          "登录后在请求体传 token。只读，不需要幂等键，不占用邀请次数。无效返回 410，满员返回 409。";
      if (path === "members/me")
        spec.description =
          "昵称仅用于本次旅行，在队成员重名返回 409 DISPLAY_NAME_TAKEN。";
      if (path === "sessions/wechat")
        spec.description =
          "可选 display_name 仅在首次创建账号时生效。未提供时自动分配。";
      if (path === "sessions/guest")
        spec.description =
          "Demo 游客入口。提交空对象或 display_name，保存返回的会话令牌。每次调用新建独立身份，未开放时返回 503。";
      if (path === "trips/{id}" && method === "patch")
        spec.description =
          "仅管理人可修改 city、place_id、timezone。更换城市未指定 place_id 时清空旧编号。清单和认领记录保留，旧地点相关结果失效。";
      if (path === "checks")
        spec.description =
          "新任务完成后按 result_ref.new_suggestion_ids 提醒。已完成结果被复用时无新增提醒，重复轮询同一 run_id 不重复提醒。";
      if (path === "checks/{run_id}")
        spec.description =
          "suggestions 是该轮新增记录。pending_suggestions 是沿用原编号的有效旧待办。只提醒新增且 valid 为真的记录。重复项 needs_profile 为真时先用 set_profile 补齐资料。数量建议由程序补齐，按 item_ids[0] 关联当前 quantity_gaps 的 item_id，同一行只展示一次。";
      if (path === "suggestions/{sid}/decisions") {
        spec.description =
          "新增个人物品时，accept 传 audience_member_ids，modify 在 changes 内传该字段。仅本人传自己的 member_id 数组，省略时对全员生效。共用品及补量操作不接受该字段。";
        spec.requestBody.content["application/json"].example = {
          expected_revision: 8,
          action: "accept",
          audience_member_ids: ["f01c3193-06a7-453d-803b-818ba518fc38"],
        };
      }
      spec.operationId =
        method +
        "_" +
        path.replace(/[{}]/g, "").replaceAll("/", "_").replaceAll("-", "_");
      for (const param of spec.parameters ?? [])
        if (param.in === "path") param.schema = id;
      if (path === "checklist") {
        spec.parameters.push({
          in: "header",
          name: "If-None-Match",
          schema: str,
        });
        spec.responses[304] = { description: "版本未变化" };
      }
      if (path === "invites/{invite_id}")
        spec.parameters.push({
          in: "header",
          name: "If-Match",
          required: true,
          schema: str,
        });
      if (path === "trips" && method === "get")
        spec.parameters = [
          { name: "cursor", in: "query", schema: str },
          {
            name: "mode",
            in: "query",
            schema: { ...str, enum: ["solo", "group"] },
          },
          {
            name: "limit",
            in: "query",
            schema: { ...int, minimum: 1, maximum: 50, default: 20 },
          },
        ];
      spec.responses = body
        ? { [status]: { description: title + "成功", ...result(body) } }
        : { 204: { description: "注销成功" } };
      if (path === "checklist") {
        spec.responses[304] = { description: "版本未变化" };
        spec.responses[200].headers = { ETag: { schema: str } };
      }
      if (path === "trips" && method === "post")
        spec.responses[200] = {
          description:
            "重放已生成的草稿，或生成服务未配置时提示手动填写。尚未创建正式行程。",
          ...result(
            obj({
              ...initial,
              generation_error: str,
              operation_id: id,
              reused: bool,
            }),
          ),
        };
      if (async)
        spec.responses[202] = {
          description: "使用 poll_url 轮询，不重复提交",
          ...result(ref("Ticket")),
        };
      spec.responses.default = {
        description: "请求失败",
        content: { "application/json": { schema: ref("Error") } },
      };
      if (path === "changes") {
        spec.requestBody.content["application/json"].example = {
          expected_revision: 7,
          operations: [
            {
              op: "claim",
              item_id: "f01c3193-06a7-453d-803b-818ba518fc38",
              qty: 1,
            },
          ],
        };
        spec.responses[409] = {
          description: "版本或认领冲突",
          content: {
            "application/json": {
              schema: ref("Error"),
              example: {
                request_id: "815f5641-519d-421e-a35c-fe11f778148e",
                revision: 8,
                error: {
                  code: "REVISION_CONFLICT",
                  message: "内容已更新，请刷新后确认。",
                  retryable: false,
                },
              },
            },
          },
        };
      }
    }
  }
  if (count !== Object.keys(routes).length) throw Error("接口缺失");
}

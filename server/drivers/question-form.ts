import type { QuestionAnswers } from "../types.js";

/** ACP / MCP elicitation 表单与现有提问卡片之间的共用换算。 */
export interface FormQuestion {
  key: string;
  question: string;
  options: Array<{ label: string; value: string | boolean; description?: string }>;
  multiSelect: boolean;
  header?: string;
  /** 自由文本写入的字段；缺省表示只能选列出的选项。 */
  otherKey?: string;
  minLength?: number;
  maxLength?: number;
}

/**
 * 没有应答方式的通知或事件，名字像提问时返回它，供前端提示用户。
 * shortcut: 只按名字猜，CLI 换用全新名字时仍只有原始事件；出现漏报再补关键词。
 */
export function promptLike(name: unknown): { unsupportedPrompt: string } | undefined {
  return typeof name === "string" && /question|elicit|user_?input/i.test(name) ? { unsupportedPrompt: name } : undefined;
}

/** 答案按题干和选项文本对应，重名时编号区分。 */
export function uniqueTexts(texts: string[]): string[] {
  const seen = new Set<string>();
  return texts.map((text) => {
    let name = text;
    for (let n = 2; seen.has(name); n++) name = `${text} (${n})`;
    seen.add(name);
    return name;
  });
}

/** 读取单选、多选字段的选项；不是选择字段时 options 为空，无法表达时返回 undefined。 */
export function formChoices(schema: Record<string, any>): Pick<FormQuestion, "options" | "multiSelect"> | undefined {
  const multiSelect = schema.type === "array";
  const source = multiSelect ? schema.items ?? {} : schema;
  const raw = source.anyOf ?? source.oneOf
    ?? (Array.isArray(source.enum) ? source.enum.map((value: unknown, i: number) => ({ const: value, title: source.enumNames?.[i] })) : []);
  if (!Array.isArray(raw)) return undefined;
  const options = raw.map((option: any) => {
    const title = String(option?.title || option?.const || "").trim();
    return {
      // 多选答案以逗号连接回传；标签里的逗号换成全角即可无歧义拆回，原值仍取 const。
      label: multiSelect ? title.replaceAll(",", "，") : title,
      value: option?.const,
      ...(typeof option?.description === "string" ? { description: option.description } : {}),
    };
  });
  if (options.some((option) => !option.label || typeof option.value !== "string")) return undefined;
  if (multiSelect && (!options.length || (schema.minItems ?? 0) > 1 || (schema.maxItems ?? Infinity) < options.length)) return undefined;
  uniqueTexts(options.map((option) => option.label)).forEach((label, i) => { options[i]!.label = label; });
  return { options, multiSelect };
}

/** 提问卡片答案 → 表单 content。 */
export function formContent(label: string, questions: FormQuestion[], answers?: QuestionAnswers): Record<string, string | boolean | string[]> {
  if (!answers || Object.keys(answers).length !== questions.length) throw new Error(`${label} 提问必须回答全部问题`);
  const content: Record<string, any> = Object.create(null);
  for (const question of questions) {
    if (!Object.hasOwn(answers, question.question)) throw new Error(`${label} 提问缺少答案：${question.question}`);
    const answer = answers[question.question]!.trim();
    const exact = question.options.find((option) => option.label === answer);
    const labels = exact ? [answer] : answer.split(",").map((item) => item.trim());
    const listed = (question.multiSelect || labels.length === 1) && new Set(labels).size === labels.length
      && labels.every((item) => question.options.some((option) => option.label === item));
    if (!listed && answer && question.otherKey) {
      const { minLength = 0, maxLength = Infinity } = question;
      const length = [...answer].length;
      if (length < minLength) throw new Error(`${label} 提问答案至少 ${minLength} 个字符：${question.question}`);
      if (length > maxLength) throw new Error(`${label} 提问答案最多 ${maxLength} 个字符：${question.question}`);
      content[question.otherKey] = answer;
      continue;
    }
    if (!question.multiSelect && labels.length !== 1) throw new Error(`${label} 提问只允许单选：${question.question}`);
    if (!listed) throw new Error(`${label} 提问只接受列出的选项，不支持「其他」：${question.question}`);
    const values = question.options.filter((option) => labels.includes(option.label)).map((option) => option.value);
    content[question.key] = question.multiSelect ? values : values[0]!;
  }
  return content;
}

/** permission_request 中供前端渲染的题目。 */
export function questionPayload(questions: FormQuestion[]) {
  return {
    questions: questions.map((q) => ({ question: q.question, header: q.header,
      options: q.options.map(({ label, description }) => ({ label, description })), multiSelect: q.multiSelect,
      otherSupported: Boolean(q.otherKey) })),
    otherSupported: questions.every((q) => q.otherKey),
  };
}

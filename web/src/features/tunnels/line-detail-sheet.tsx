import { Pencil, Trash2 } from "lucide-react";

import { actionState, BlockedHint } from "@/components/shared/action-guard";
import { DescriptionItem, DescriptionList } from "@/components/shared/description-list";
import { PageBody, Section } from "@/components/shared/layout";
import { ResourceStatePanel } from "@/components/shared/resource-state";
import { StatBar, StatBarItem } from "@/components/shared/stat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { Line } from "@/lib/api/types";

/**
 * 线路详情。原来线路没有详情视图——点名字直接打开编辑弹窗，
 * 也就是说「查看」和「修改」是同一个动作。这里把两者分开，
 * 和节点、租户、转发保持同一条语法：点击行 → 详情 → 详情里才有编辑与危险操作。
 */
export function LineDetailSheet({
  line,
  open,
  onOpenChange,
  tenantNames,
  onEdit,
  onDelete,
}: {
  line: Line | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantNames: Map<string, string>;
  onEdit: (line: Line) => void;
  onDelete: (line: Line) => void;
}) {
  const edit = actionState(line, "edit");
  const remove = actionState(line, "delete");
  if (!line) return null;

  const assigned = line.tenant_ids ?? [];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {/* 没有描述段落，明说一句，免得 Radix 每次打开都警告缺 aria-describedby */}
      <SheetContent className="overflow-y-auto sm:max-w-lg" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            {line.name}
            <Badge variant="outline">{line.type === "relay" ? "中转" : "直连"}</Badge>
          </SheetTitle>
        </SheetHeader>

        <PageBody className="mt-section">
          <ResourceStatePanel state={line} />

          <StatBar>
            <StatBarItem label="承载转发" value={line.forwards_count} />
            <StatBarItem label="可用端口" value={line.ports_available} tone={line.ports_available === 0 ? "warn" : "default"} />
            <StatBarItem label="已占用" value={line.ports_used} />
          </StatBar>

          <section className="surface-section">
            <h3 className="section-title">地址与端口</h3>
            <DescriptionList className="mt-field">
              <DescriptionItem term="客户端访问地址" mono>{line.access_host}</DescriptionItem>
              <DescriptionItem term="节点接收地址" mono>{line.bind_address ?? "—"}</DescriptionItem>
              <DescriptionItem term="入口节点" mono>{line.ingress_node_id ?? "—"}</DescriptionItem>
              {line.type === "relay" ? <DescriptionItem term="出口节点" mono>{line.exit_node_id ?? "—"}</DescriptionItem> : null}
              <DescriptionItem term="端口范围" mono>
                {line.port_start && line.port_end ? `${line.port_start}–${line.port_end}` : "未限定"}
              </DescriptionItem>
              <DescriptionItem term="接受新转发">{line.allow_new_forwards ? "是" : "否"}</DescriptionItem>
              <DescriptionItem term="线路编号" mono>{line.id}</DescriptionItem>
            </DescriptionList>
            {line.ports_used > line.forwards_count ? (
              <p className="mt-field text-body-sm text-muted-foreground">
                占用端口多于转发数，差额是后台清理任务仍在保留的端口。
              </p>
            ) : null}
          </section>

          <Section title="租户授权" headingLevel="h3" description="只有被授权的租户能在这条线路上创建转发。">
            {assigned.length ? (
              <div className="flex flex-wrap gap-1.5">
                {assigned.map((id) => (
                  <Badge key={id} variant="secondary">
                    {tenantNames.get(id) ?? id}
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed p-card text-body-sm text-muted-foreground">
                还没有分配给任何租户，目前只有管理员可以在这条线路上创建转发。
              </p>
            )}
          </Section>

          <Section title="管理" headingLevel="h3">
            <div className="flex flex-col gap-inline sm:flex-row">
              <Button variant="outline" disabled={!edit.allowed} onClick={() => onEdit(line)}>
                <Pencil aria-hidden />
                编辑线路
              </Button>
              <Button variant="outline" className="border-danger-line text-danger-ink hover:text-danger-ink" disabled={!remove.allowed} onClick={() => onDelete(line)}>
                <Trash2 aria-hidden />
                删除线路
              </Button>
            </div>
            <BlockedHint reason={edit.allowed && remove.allowed ? null : remove.reason ?? edit.reason} />
          </Section>
        </PageBody>
      </SheetContent>
    </Sheet>
  );
}

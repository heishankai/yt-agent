import { useEffect, useRef, useState } from 'react';
import { Flex, Pagination, Select, Spin, Table, Typography } from 'antd';
import { useSize } from 'ahooks';
import type { SheetPage } from './sheet';
import type { ViewerProps } from './index';

export default function Sheet({ buffer, ext, fail }: ViewerProps) {
  const worker = useRef<Worker>();
  const container = useRef<HTMLDivElement>(null);
  const height = useSize(container)?.height ?? 420;
  const [page, setPage] = useState<SheetPage>();
  useEffect(() => {
    const reader = new Worker('/preview/sheet.js');
    worker.current = reader;
    const reject = () => fail('表格过大或格式异常，请下载查看');
    const timeout = window.setTimeout(reject, 15000);
    reader.onerror = reject;
    reader.onmessage = ({ data }) => {
      clearTimeout(timeout);
      if (data) setPage(data);
      else reject();
    };
    reader.postMessage({ buffer, ext }, [buffer]);
    return () => {
      clearTimeout(timeout);
      reader.terminate();
    };
  }, [buffer, ext, fail]);

  if (!page) return <Spin />;
  const { names, sheet, columns, rows, total, current, pageSize, limited } = page;
  return (
    <Flex vertical gap="small" ref={container} style={{ height: '100%' }}>
      <Flex align="center" gap="small" wrap>
        <Select
          aria-label="工作表"
          style={{ width: 155 }}
          value={sheet}
          options={names.map((label, value) => ({ label, value }))}
          onChange={(sheet) => worker.current?.postMessage({ sheet })}
        />
        <Pagination
          simple
          current={current}
          total={total}
          pageSize={pageSize}
          showSizeChanger={false}
          hideOnSinglePage
          onChange={(current) => worker.current?.postMessage({ sheet, current })}
        />
        <Typography.Text type="secondary">{limited ? '仅预览前 10000 行、64 列' : total + ' 行'}</Typography.Text>
      </Flex>
      <Table
        key={sheet + '-' + current}
        virtual
        size="small"
        bordered
        rowKey="number"
        dataSource={rows}
        pagination={false}
        scroll={{ x: 56 + columns.length * 140, y: Math.max(160, height - 120) }}
        columns={[
          { title: '#', width: 56, dataIndex: 'number', fixed: 'start' },
          ...columns.map((title, i) => ({ title, dataIndex: ['cells', i], width: 140, ellipsis: true })),
        ]}
      />
    </Flex>
  );
}

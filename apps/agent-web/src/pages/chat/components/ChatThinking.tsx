import { CodeOutlined } from '@ant-design/icons';
import { ThinkingStatus } from '../styled';

const ChatThinking = () => (
  <ThinkingStatus role="status" align="center" gap={8}>
    <CodeOutlined aria-hidden />
    正在思考…
  </ThinkingStatus>
);

export default ChatThinking;

# QA Report - Blockchain Lab 02

Ngày kiểm thử: 2026-12-06 (Asia/Saigon)

Phiên bản được kiểm thử: commit `fe390cf03bbcefcd9b1dfa1ca1a6941c3f9255a9` cùng các bản sửa QA chưa commit trong working tree.

## Kết luận

Mã nguồn đáp ứng luồng cốt lõi của đề bài: tạo P2PKH, tạo P2SH multisig 2-of-2, kiểm tra UTXO đầu vào, ký ECDSA, finalize giao dịch, kiểm tra dust/phí và broadcast. Tám trên tám integration check offline đã qua trên Node.js 22.17.0. Ngoài ra, hai luồng đã được nghiệm thu bằng giao dịch thật trên Bitcoin Testnet4 và được mempool.space chấp nhận.

Chuỗi bằng chứng công khai gồm funding faucet → P2PKH spend → multisig 2-of-2 spend. Ảnh và JSON explorer được lưu trong thư mục `evidence/`.

## Lỗi phát hiện và xử lý

| Mức độ | Phát hiện ban đầu | Cách xử lý | Trạng thái |
| --- | --- | --- | --- |
| Critical | `bitcoinjs-lib` 6.1.7 bị ảnh hưởng bởi GHSA-8vv3-6qpc-gpw6. | Nâng yêu cầu tối thiểu lên 6.1.8; lockfile hiện cài 6.1.10. | Đã sửa; `npm audit` báo 0 lỗ hổng. |
| Medium | CLI P2PKH mô tả địa chỉ nhận là tùy chọn nhưng parser dùng chung lại bắt buộc ít nhất một tham số. | Bổ sung tùy chọn `requireDestination`; P2PKH cho phép bỏ địa chỉ và mặc định gửi về địa chỉ nguồn, multisig vẫn bắt buộc. | Đã sửa và có test hồi quy. |
| Medium | `Code/README.md` trống, không có hướng dẫn cài đặt, chạy, an toàn private key hoặc kiểm thử. | Viết hướng dẫn đầy đủ cho Testnet3/Testnet4, dry-run, broadcast, audit và bảo vệ WIF. | Đã sửa. |
| Medium | Không có test tự động hoặc script `npm test`. | Thêm integration test với Mempool API giả lập cục bộ. | Đã sửa; 8/8 PASS. |
| High | Integration test ban đầu tạo lại `data/*.json`, có thể ghi đè khóa của ví đã nạp Testnet BTC. | Test hiện sao lưu và khôi phục cả hai wallet trong `finally`; hash trước và sau test được xác nhận không đổi. | Đã xử lý. |
| High | Ban đầu không có TXID công khai hoặc dữ liệu chứng minh giao dịch thật trên Testnet. | Đã nạp Testnet4 BTC, broadcast P2PKH và multisig, lưu JSON cùng ảnh bằng chứng. | Đã xử lý. |

## Kết quả kiểm thử tự động

1. Tạo file ví P2PKH và 2-of-2 thành công.
2. Địa chỉ P2PKH, scriptPubKey hex và ASM nhất quán.
3. Redeem script 2-of-2, địa chỉ P2SH và scriptPubKey nhất quán.
4. P2PKH xác minh UTXO, ký, finalize và mock-broadcast thành công.
5. P2PKH cho phép bỏ địa chỉ nhận và mặc định về địa chỉ nguồn.
6. Multisig tạo đúng hai chữ ký khác nhau, xác minh, finalize và mock-broadcast thành công.
7. Output 100 sats bị từ chối vì dưới dust limit 546 sats.
8. File ví bị sửa public key bị phát hiện trước khi truy cập mạng.

Lệnh tái hiện:

```text
cd Code
npm ci
npm run check
npm test
npm audit
```

## Bằng chứng Testnet4 công khai

| Bước | TXID | Giá trị chính | Phí | Explorer |
| --- | --- | ---: | ---: | --- |
| Faucet funding P2PKH | `951e91d97dea954b60d31fa3a62f47ff7fb11c6834deeffb0cdcc40d68deb478` | 269.183 sats | 228 sats | https://mempool.space/testnet4/tx/951e91d97dea954b60d31fa3a62f47ff7fb11c6834deeffb0cdcc40d68deb478 |
| Task 1 - P2PKH spend | `93a94f8aa7d67784032172544dcc83edadbd7feb1b835c7ac7cc19e3d3f5120a` | 130.000 sats đến P2SH | 225 sats | https://mempool.space/testnet4/tx/93a94f8aa7d67784032172544dcc83edadbd7feb1b835c7ac7cc19e3d3f5120a |
| Task 2 - multisig spend | `6dc677a2017904cabef16901248615404c89ee9b7064c53e26afe1b812481ef2` | 60.000 sats về P2PKH | 338 sats | https://mempool.space/testnet4/tx/6dc677a2017904cabef16901248615404c89ee9b7064c53e26afe1b812481ef2 |

## Việc cần làm trước khi nộp

1. Kiểm tra lại trạng thái xác nhận của ba TXID trên explorer.
2. Điền mã nhóm, MSSV và họ tên đầy đủ trong báo cáo.
3. Không đưa `Code/data/*.json` vào file nộp vì chứa private key/WIF Testnet.
4. Nén đúng cấu trúc `<Group ID>.zip`, gồm `Code/` và `Report.pdf`.

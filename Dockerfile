FROM public.ecr.aws/lambda/nodejs:24
COPY package.json package-lock.json ${LAMBDA_TASK_ROOT}/
RUN npm ci --omit=dev
COPY server/ ${LAMBDA_TASK_ROOT}/server/
CMD ["server/aws.apiHandler"]
